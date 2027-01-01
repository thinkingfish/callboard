// Memory-aware launches, reporting, cleanup, and the watcher's health, with
// the fake harness. Memory comes from fake /proc files the test writes
// (test/helpers.ts), never from consuming real memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, advance, basicInitiative, clockNow, rows, setup, tickLockHolder, waitFor, type Env } from './helpers.ts';

interface P { id: string; status: string; state: string }
const parts = (e: Env, task: string) => rows<P>(e, 'SELECT id, status, state FROM participants WHERE task_id = ? ORDER BY id', task);
const running = (e: Env, task: string) => parts(e, task).filter((p) => p.status === 'running').length;

test('a launch waits below the memory threshold, starts by itself once memory is available, oldest first, and at once with --force', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', task, '--template', 'fakepair');
  e.memory({ available: 1.5 });

  const out = e.cb('start', task);
  assert.match(out, /demo\.1\.author: waiting: 1\.5 GiB of memory is available, below the 4 GiB threshold \(resources\.min-available\)\. Callboard starts it by itself once memory is available \(the watcher must be running\); to start it now: callboard start demo\.1 --role author --force/);
  assert.match(out, /demo\.1\.reviewer: waiting: /);
  assert.equal(e.sessions().length, 0, 'nothing started');

  const att = e.cb('attention');
  assert.match(att, /\[waiting: memory\] Initiative demo · demo\.1 [^·\n]+ · \d+s ago\n {3}author fake-author and reviewer fake-reviewer of demo\.1 wait to start \(start, since [^)]+\): 1\.5 GiB of memory is available, below the 4 GiB threshold \(resources\.min-available\)\. Largest consumers: no Callboard sessions are running\. everything else on this machine: [\d.]+ GiB\. Callboard starts it by itself once there is room, oldest first\./);
  assert.match(att, /→ raise the threshold: callboard pref set resources\.min-available <smaller size>\n {5}or start it now: callboard start demo\.1 --force/);
  assert.match(e.cb('status'), /author {3}fake-author .* · waiting to start since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d: 1\.5 GiB of memory is available, below the 4 GiB threshold \(resources\.min-available\); starts by itself once memory is available, or now with: callboard start demo\.1 --role author --force/);

  // A pass while memory is still short starts nothing.
  e.cb('tick');
  assert.equal(e.sessions().length, 0);

  // Memory frees up: each pass starts the oldest waiting launch, one at a time.
  e.memory({ available: 8 });
  await e.tickUntil('both sessions running', () => running(e, task) === 2);
  const order = rows<{ participant_id: string }>(e, 'SELECT participant_id FROM launches ORDER BY id').map((r) => r.participant_id);
  assert.deepEqual(order, ['demo.1.author', 'demo.1.reviewer'], 'oldest first, author before reviewer');
  assert.equal(rows(e, 'SELECT 1 FROM launch_waits').length, 0);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'launch-resumed'").length, 2);
  assert.doesNotMatch(e.cb('attention'), /waiting: memory/);

  // The session limit holds the next launch; --force starts it at once.
  e.cb('pref', 'set', 'resources.max-sessions', '2');
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/demo-2');
  e.cb('plan', 'demo.2', '--template', 'fakepair', '--role', 'author');
  assert.match(e.cb('start', 'demo.2'), /demo\.2\.author: waiting: session limit: 1st in line, 2 of 2 sessions \(resources\.max-sessions\)\. Callboard starts it by itself once a place is free/);
  assert.doesNotMatch(e.cb('attention'), /\[waiting: |max-sessions/, 'its turn comes by itself: nothing for the developer to do');
  assert.match(e.cb('start', 'demo.2', '--role', 'author', '--force'), /demo\.2\.author: started cb\w+-demo-2-author-L3/);
  assert.equal(rows(e, 'SELECT 1 FROM launch_waits').length, 0);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'launch-unwaited' AND detail LIKE '%started with --force'").length, 1);

  // Retry goes through the same gate; so does memory pressure.
  e.cb('pref', 'unset', 'resources.max-sessions');
  e.memory({ available: 8, pressure: 42 });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/demo-3');
  e.cb('plan', 'demo.3', '--template', 'fakepair', '--role', 'author');
  assert.match(e.cb('start', 'demo.3'), /waiting: memory pressure is 42% \(some avg10\), above the 20% threshold \(resources\.max-pressure\)/);

  // Closing the task drops its waiting launch.
  e.cb('close', 'demo.3', '--abandon', '--reason', 'not needed');
  assert.equal(rows(e, 'SELECT 1 FROM launch_waits').length, 0);
});

/** A path as /proc/mounts writes it: white space and backslashes in octal. */
const mountField = (path: string) => path.replace(/[ \t\n\\]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`);

test('callboard resources reports memory, swap, pressure, tmpfs, and Callboard\'s sessions by task from injected files; [memory] and [cleanup] name ended tasks first', async (t) => {
  const e = setup(t);
  e.memory({ available: 5.5, total: 32, swapTotal: 4, swapFree: 0.25, pressure: 12.5 });
  // The checkout's file system stands in for a tmpfs: attention names one only when it holds 64 MiB or more, which the one the tests' files are on may not.
  const fakeTmpfs = ROOT;
  writeFileSync(join(e.dir, 'proc-mounts'), `tmpfs ${mountField(fakeTmpfs)} tmpfs rw 0 0\n/dev/sda1 / ext4 rw 0 0\n`);

  let r = e.cb('resources');
  assert.match(r, /^Memory {5}5\.5 GiB available of 32 GiB; a launch waits below 4 GiB \(resources\.min-available\)$/m);
  assert.match(r, /^Swap {7}3\.8 GiB used of 4 GiB$/m);
  assert.match(r, /^Pressure {3}12\.5% \(some avg10\); a launch waits above 20% \(resources\.max-pressure\)$/m);
  assert.match(r, /^Sessions {3}0 Callboard sessions running; no limit \(resources\.max-sessions\)$/m);
  const shown = r.split('\n').find((l) => l.startsWith('tmpfs '))!;
  assert.ok(shown.startsWith(`tmpfs      ${fakeTmpfs} `), shown);
  assert.match(shown.slice(`tmpfs      ${fakeTmpfs} `.length), /^\S+ \S+ of /);
  assert.match(r, /^Callboard {2}sessions 0 B$/m);
  assert.match(r, /^ {11}everything else on this machine: 26\.5 GiB$/m, 'total less available, less the sessions shown');
  assert.match(r, /test temp space not measured yet/);

  // A solo task that finished keeps its worker's session until it is closed.
  const prof = e.profile('acme', { worker: [{ match: 'You are the worker', do: [{ done: 'Result: done.' }] }] });
  basicInitiative(e, { profileDir: prof });
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  e.cb('plan', 'demo.1', '--template', 'fakesolo');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', 'demo.1');
  await e.tickUntil('the worker finished and idle', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'finished'").length > 0 && parts(e, 'demo.1')[0]!.state === 'idle');

  r = e.cb('resources');
  assert.match(r, /^Sessions {3}1 Callboard session running/m);
  assert.match(r, /^Callboard {2}sessions \d[\d.]* [KMG]iB; by workspace: acme \d[\d.]* [KMG]iB \(1 session\)\n {11}by task, those done and idle first:\n {13}demo\.1 \(finished; worker idle\) \d[\d.]* [KMG]iB → callboard close demo\.1$/m);
  assert.match(r, /test temp space \d+ \w+ in 0 directories under /);
  assert.match(r, /^Watcher {4}last pass \d+s ago$/m);
  e.cb('pref', 'set', 'resources.max-sessions', '4');
  assert.match(e.cb('resources'), /session limit: a launch waits its turn at 4 per workspace \(resources\.max-sessions\)/);

  // Memory runs short while a session runs: [memory] names the finished task first, with the command that frees it.
  e.memory({ available: 2, total: 32 });
  e.cb('tick');
  const att = e.cb('attention');
  assert.match(att, /\[memory\] - · - · \d+s ago\n {3}2 GiB of memory is available, below the 4 GiB threshold \(resources\.min-available\), while 1 Callboard session runs holding [\d.]+ [KMG]iB\. Largest consumers: Callboard sessions by task: demo\.1 \(finished; worker idle\) [\d.]+ [KMG]iB\. tmpfs \(held in memory\): /);
  assert.match(att, /→ close a task that is done: callboard close demo\.1\n {5}or see everything: callboard resources/);
  const key = rows<{ value: string }>(e, "SELECT value FROM settings WHERE key = 'memory_low_since'")[0]!.value;
  e.cb('tick');
  assert.equal(rows<{ value: string }>(e, "SELECT value FROM settings WHERE key = 'memory_low_since'")[0]!.value, key, 'one item while memory stays short');
  e.memory({ available: 8 });
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[memory\]/);

  // An ended task idle for longer than idle-after (30 min by default) is listed for cleanup.
  // The advance may cross midnight, and then the idle time carries its date.
  advance(e, 31 * 60_000);
  assert.match(e.cb('attention'), /\[cleanup\] Initiative demo · demo\.1 [^·\n]+ · [^\n]*\n {3}demo\.1 is finished, and its 1 session has been idle since (\d{4}-\d\d-\d\d )?\d\d:\d\d, holding [\d.]+ [KMG]iB\.\n {3}→ if you are done with it: callboard close demo\.1/);
  assert.match(e.cb('close', 'demo.1'), /temp files of demo\.1\.worker \(L1\): removed /);
  assert.doesNotMatch(e.cb('attention'), /\[cleanup\]/);
});

test('the sweep lists what Callboard does not track, with sizes and commands, and removes only what the developer names', (t) => {
  const e = setup(t);
  const tmp = join(e.dir, 'tmp');
  e.cb('pref', 'set', 'resources.cleanup-size', '1MiB');
  // A session named like this home's that its database never launched, and one of another home working in a temp directory.
  const orphan = `${e.tag}ghost-1-author-L99`;
  const foreign = `cb${e.tag.slice(2, 6) === 'ffff' ? 'fffe' : 'ffff'}-demo-9-author-L1`;
  const elsewhere = `cb${e.tag.slice(2, 6) === 'eeee' ? 'eeed' : 'eeee'}-demo-8-author-L1`;
  mkdirSync(join(tmp, 'work'));
  // On this test's tmux server, which the sweep looks at, as another home's left on a shared server.
  e.tmux('new-session', '-d', '-s', orphan, '-c', tmp, 'sleep', '300');
  e.tmux('new-session', '-d', '-s', foreign, '-c', join(tmp, 'work'), 'sleep', '300');
  e.tmux('new-session', '-d', '-s', elsewhere, '-c', e.repo, 'sleep', '300');
  t.after(() => [foreign, elsewhere].forEach((s) => spawnSync('tmux', [...(e.server ? ['-L', e.server] : []), 'kill-session', '-t', `=${s}`])));
  // A large temp directory, and test directories left by an old run.
  mkdirSync(join(tmp, 'big'));
  writeFileSync(join(tmp, 'big', 'blob'), Buffer.alloc(2 * 1024 * 1024, 1));
  // Files changed now and two hours ago on Callboard's clock, which may not be the real one (startOffset in test/helpers.ts).
  const now = new Date(clockNow(e));
  for (const p of [join(tmp, 'big', 'blob'), join(tmp, 'big')]) utimesSync(p, now, now);
  const old = join(tmp, 'cb-e2e-old');
  mkdirSync(join(old, 'home'), { recursive: true });
  writeFileSync(join(old, 'home', 'callboard.db'), Buffer.alloc(2 * 1024 * 1024, 1));
  const past = new Date(now.getTime() - 2 * 3600_000);
  for (const p of [join(old, 'home', 'callboard.db'), join(old, 'home'), old]) utimesSync(p, past, past);

  e.cb('tick');
  const att = e.cb('attention');
  assert.match(att, new RegExp(`\\[cleanup\\] - · - · [^\\n]*\\n {3}${orphan}: a tmux session named like this Callboard home's, which its database has no launch for \\([\\d.]+ [KMG]iB resident\\)\\.\\n {3}→ if it is not yours to keep: callboard cleanup session ${orphan}`));
  assert.match(att, new RegExp(`${foreign}: a tmux session of another Callboard home, working in ${join(tmp, 'work')} \\(left by a test run\\)`));
  assert.doesNotMatch(att, new RegExp(elsewhere), "another home's session outside a temp directory is that home's to track");
  assert.match(att, new RegExp(`${join(tmp, 'big')}: a temp directory Callboard did not create, last modified \\d+s ago \\(2 MiB on disk\\)\\.\\n {3}→ if you do not need it: callboard cleanup temp ${join(tmp, 'big')}`));
  assert.match(att, /1 test temp directory \(cb-e2e-\*, cb-test-\*, cb-run-\*\) left by test runs \(2 MiB in all\)\.\n {3}→ callboard cleanup tests/);
  assert.match(e.cb('resources'), /test temp space 2 MiB in 1 directory under /);
  e.cb('workspace', 'set', 'acme-none', '--fake', e.profile('acme-none'));
  assert.doesNotMatch(e.cb('attention', '--workspace', 'acme-none') ?? '', /\[cleanup\]/);

  // Only what is named, and only what Callboard does not track.
  assert.match(e.cbRaw({}, 'cleanup', 'session', 'my-own-session').out, /not named like a Callboard session/);
  assert.match(e.cbRaw({}, 'cleanup', 'temp', e.repo).out, /is not inside a temp directory/);
  assert.match(e.cb('cleanup', 'session', orphan), new RegExp(`killed tmux session ${orphan}`));
  assert.ok(!e.sessions().includes(orphan));
  assert.match(e.cb('cleanup', 'temp', join(tmp, 'big')), new RegExp(`removed ${join(tmp, 'big')} \\(2 MiB\\)`));
  assert.ok(!existsSync(join(tmp, 'big')));
  assert.match(e.cb('cleanup', 'tests'), /removed 1 test directory \(2 MiB\) and 0 tmux sessions/);
  assert.ok(!existsSync(old));
  const left = e.cb('attention');
  assert.doesNotMatch(left, new RegExp(`${orphan}|big|test temp director`));
});

test('status and attention say when the watcher has stopped while sessions run; watch waits for a lock whose holder is exiting', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', 'demo.1', '--template', 'fakepair', '--role', 'author');
  e.cb('start', 'demo.1');
  await e.tickUntil('demo.1 running', () => running(e, 'demo.1') === 1);
  assert.doesNotMatch(e.cb('status'), /watcher is not running/);

  // No pass for 16 minutes, as on 2026-11-29. Across midnight, the last pass carries its date.
  advance(e, 16 * 60_000);
  const cmd = `CALLBOARD_HOME=${e.home} callboard watch --interval 3`;
  const status = e.cb('status');
  assert.match(status, /^! The watcher is not running: the last pass was at (\d{4}-\d\d-\d\d )?\d\d:\d\d \(16m ago\), while 1 Callboard session runs\. Until a pass runs, no submission, question, or hook event is processed and nothing is delivered\.\n {2}To start it, for example in tmux: tmux new-session -d -s callboard-watch '([^']+)'/m);
  assert.equal(/tmux new-session -d -s callboard-watch '([^']+)'/.exec(status)![1], cmd);
  assert.match(e.cb('attention'), /^Something looks wrong \(\d+\)\n1\. \[watcher\] - · - · 16m ago\n {3}The watcher is not running/);

  // A holder of the tick lock past the pass threshold, not a stopped watcher, is why no pass runs:
  // status, attention, and resources name it, and none says to start a watcher, which may be running.
  const stuck = await tickLockHolder(e, "a watcher's pass", clockNow(e) - 5 * 60_000);
  for (const [cmd, first] of [['status', /^! The tick lock has been held for 5m \d\ds/], ['attention', /^Something looks wrong \(\d+\)\n1\. \[lock\] - · - · 5m ago/], ['resources', /\nTick lock {2}The tick lock has been held for 5m \d\ds/]] as const) {
    const out = e.cb(cmd);
    assert.match(out, first, cmd);
    assert.match(out, new RegExp(`callboard process ${stuck.pid} \\(a watcher's pass\\)`), cmd);
    assert.doesNotMatch(out, /watcher is not running|tmux new-session/, cmd);
  }
  stuck.kill();
  await waitFor('the holder to exit', () => !/\[lock\]/.test(e.cb('attention')), { env: e });

  // A watcher started while the old one still holds the watcher lock waits for it to exit.
  const holder = spawn('sleep', ['3']);
  writeFileSync(join(e.home, 'watch.lock'), String(holder.pid));
  const w = spawn(join(ROOT, 'bin', 'callboard'), ['watch', '--interval', '1'], { env: e.env, stdio: ['ignore', 'pipe', 'pipe'] });
  e.stopFirst(() => w.kill('SIGKILL'));
  let out = '';
  w.stdout.on('data', (d) => (out += d));
  w.stderr.on('data', (d) => (out += d));
  await waitFor('the watcher to start watching', () => /watching every 1s/.test(out) || w.exitCode !== null, { env: e });
  assert.match(out, new RegExp(`waiting up to 30s for the watcher already running \\(callboard process ${holder.pid}\\) to exit\\nwatching every 1s`));
  // Its passes clear the warning.
  await waitFor("the watcher's passes to clear the warning", () => !/watcher is not running/.test(e.cb('status')), { env: e });
  assert.equal(rows<{ value: string }>(e, "SELECT value FROM settings WHERE key = 'watch_interval_s'")[0]!.value, '1');
  // The cleanup stops the watcher, once the body has ended: killed here, mid-pass, it would leave the coverage map incomplete (test/coverage.ts).
});

test('a fake agent whose test directory is gone ends its own tmux session, so a test that dies leaves none running', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme');
  basicInitiative(e, { profileDir: prof });
  e.cb('plan', 'demo.1', '--template', 'fakepair', '--role', 'author');
  e.cb('start', 'demo.1');
  await e.tickUntil('demo.1 running', () => running(e, 'demo.1') === 1);
  assert.equal(e.sessions().length, 1);
  rmSync(prof, { recursive: true, force: true });
  await waitFor('the fake agent to end its own session, dead pane and all', () => !e.sessions().length, { env: e });
});

/** The attention items this change adds, parsed out of attention's text. */
function resourceItemTexts(out: string): string[] {
  return out.split(/\n(?=\d+\. \[)/).filter((i) => /^\d+\. \[(waiting: memory|memory|cleanup|watcher)\]/.test(i));
}

test("two workspaces: the gate counts the whole machine and keeps a workspace's reserve; an agent's or --workspace view names nothing of the other workspace", async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
  for (const [ini, branch] of [['hush', 'hush-1'], ['hush', 'hush-2'], ['hush', 'hush-3'], ['demo', 'feat/demo-2'], ['demo', 'feat/demo-3']] as const) {
    e.cb('task', 'add', ini, '--repo', e.repo, '--branch', branch, '--title', ini === 'hush' ? 'Hush title' : 'Demo work');
  }
  for (const task of ['demo.1', 'demo.2', 'demo.3', 'hush.1', 'hush.2', 'hush.3']) e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('start', 'demo.1');
  e.cb('start', 'hush.1');
  await e.tickUntil('demo.1 and hush.1 running', () => running(e, 'demo.1') === 1 && running(e, 'hush.1') === 1);
  const secret = /globex|hush|Hush/;

  // Machine-wide memory holds both workspaces' launches.
  e.memory({ available: 2, total: 32 });
  e.cb('tick');
  assert.match(e.cb('start', 'demo.2'), /waiting: 2 GiB of memory is available, below the 4 GiB threshold/);
  assert.match(e.cb('start', 'hush.2'), /waiting: 2 GiB of memory is available/);

  // The developer's own view: every workspace, broken down.
  const dev = e.cb('attention');
  assert.match(dev, /\[waiting: memory\] Hush Project · hush\.2/);
  assert.match(dev, /\[waiting: memory\] Initiative demo · demo\.2/);
  assert.match(dev, /\[memory\][^\n]*\n {3}2 GiB of memory is available[^\n]*while 2 Callboard sessions run/);
  assert.match(e.cb('resources'), /by workspace: (acme [^,]+, globex|globex [^,]+, acme) /);

  // An agent of acme, and the developer's --workspace acme view: acme in detail, the rest as one figure.
  const agent = { CALLBOARD_PARTICIPANT: 'demo.1.author' };
  for (const [label, att, res] of [
    ['agent', e.cbRaw(agent, 'attention').out, e.cbRaw(agent, 'resources').out],
    ['--workspace', e.cb('attention', '--workspace', 'acme'), e.cb('resources', '--workspace', 'acme')],
  ] as const) {
    const items = resourceItemTexts(att);
    assert.ok(items.some((i) => /\[waiting: memory\] Initiative demo · demo\.2/.test(i)), `${label}: its own waiting launch`);
    assert.ok(items.some((i) => /\[memory\][\s\S]*while 1 session of workspace acme runs[\s\S]*Largest consumers: workspace acme's sessions by task: demo\.1 [\s\S]*everything else on this machine: [\d.]+ GiB/.test(i)), `${label}: [memory] scoped:\n${items.join('\n')}`);
    for (const i of items) assert.doesNotMatch(i, secret, `${label}: ${i}`);
    assert.doesNotMatch(res, secret, `${label}: resources`);
    assert.match(res, /^Sessions {3}1 session of workspace acme running/m);
    assert.match(res, /everything else on this machine: [\d.]+ GiB/);
    assert.doesNotMatch(res, /by workspace|tmpfs|test temp/);
  }

  // An agent cannot pick another workspace with --workspace: resources refuses, and the new attention items stay on its own workspace.
  const pick = e.cbRaw(agent, 'resources', '--workspace', 'globex');
  assert.equal(pick.status, 2);
  assert.match(pick.out, /a session Callboard launched sees only its own workspace's resources/);
  assert.doesNotMatch(pick.out.replace(/--workspace globex/, ''), secret);
  assert.match(e.cbRaw(agent, 'resources', '--workspace', 'acme').out, /^Sessions {3}1 session of workspace acme running/m);
  // attention is scoped by the lane gate (src/cli/access.ts), which refuses another workspace's --workspace outright.
  const picked = e.cbRaw(agent, 'attention', '--workspace', 'globex');
  assert.equal(picked.status, 2);
  assert.match(picked.out, /you can read only your own workspace's work \(workspace acme\)/);
  assert.doesNotMatch(picked.out.replace(/--workspace globex/, ''), secret);

  // A session whose participant this home does not know is refused by the lane gate before any command reads: cli-lanes.test.ts.

  // A reserve on globex holds acme's launch, named only as other work; globex's own launch is not held by it.
  assert.match(e.cbRaw({}, 'pref', 'set', 'resources.reserve', '8GiB').out, /resources\.reserve is set only on a workspace layer/);
  e.cb('pref', 'set', '--workspace', 'globex', 'resources.reserve', '8GiB');
  e.memory({ available: 10, total: 32 });
  const held = e.cb('start', 'demo.3');
  assert.match(held, /demo\.3\.author: waiting: 10 GiB of memory is available, and a launch here must leave 12 GiB free: the 4 GiB threshold \(resources\.min-available\) and memory reserved for other work/);
  assert.doesNotMatch(held, secret);
  assert.match(e.cb('start', 'hush.3'), /hush\.3\.author: started /);
  for (const i of resourceItemTexts(e.cbRaw(agent, 'attention').out)) assert.doesNotMatch(i, secret);

  // A workspace's own session limit: acme waits at 1 of its own; globex, with 2 running, does not.
  e.cb('pref', 'unset', '--workspace', 'globex', 'resources.reserve');
  e.cb('pref', 'set', '--workspace', 'acme', 'resources.max-sessions', '1');
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/demo-4');
  e.cb('plan', 'demo.4', '--template', 'fakepair', '--role', 'author');
  assert.match(e.cb('start', 'demo.4'), /demo\.4\.author: waiting: session limit: \d\w\w in line, 1 of 1 sessions \(resources\.max-sessions\)/);

  // A leftover known to be globex's is listed for the developer and for globex, never for acme.
  e.cb('pref', 'set', 'resources.cleanup-size', '1MiB');
  const l = rows<{ temp_dir: string; adapter_ref: string }>(e, "SELECT temp_dir, adapter_ref FROM launches WHERE participant_id = 'hush.1.author'")[0]!;
  writeFileSync(join(l.temp_dir, 'big'), Buffer.alloc(2 * 1024 * 1024, 1));
  e.tmux('kill-session', '-t', `=${l.adapter_ref}`);
  // The sweep runs at most every 5 minutes.
  advance(e, 301_000);
  await e.tickUntil("globex's cleanup finding", () => rows(e, "SELECT 1 FROM cleanup_findings WHERE client = 'globex'").length === 1);
  assert.match(e.cb('attention'), /\[cleanup\][^\n]*\n {3}[^\n]*temp files of hush\.1\.author's ended session/);
  assert.match(e.cb('attention', '--workspace', 'globex'), /temp files of hush\.1\.author's ended session/);
  for (const out of [e.cb('attention', '--workspace', 'acme'), e.cbRaw(agent, 'attention').out]) {
    for (const i of resourceItemTexts(out)) assert.doesNotMatch(i, secret, i);
  }
});
