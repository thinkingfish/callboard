// Namespaced lanes: with lanes.enabled on, a client's sessions run in a
// bubblewrap lane that cannot read the database, another client's
// repositories, worktrees, and profiles, credentials, or the tmux socket;
// the exchange still runs end to end with the fake harness inside one.
// The tests that start bwrap skip, saying why, where it cannot make a
// namespace (no bwrap, or a container or AppArmor that forbids it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bwrapStatus } from '../src/lanes.ts';
import { readStatus } from '../src/agents.ts';
import { AUTHOR_STD, REVIEWER_STD, ROOT, rows, serverSocket, setup, type Cleanup, type Env } from './helpers.ts';

const bw = bwrapStatus();
const noBwrap = 'problem' in bw ? `bubblewrap cannot run lanes here: ${bw.problem}` : false;

/** A repository with the review bridge, outside the test's own repo. */
function gitRepo(e: Env, name: string): string {
  const dir = join(e.dir, name);
  mkdirSync(dir);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', `${name}@example.invalid`);
  git('config', 'user.name', name);
  writeFileSync(join(dir, 'spec.md'), 'spec\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: dir, stdio: 'pipe' });
  return dir;
}

/** Two clients: iop (in the test's repo) and customer (in a repository of its own), with customer's lane on. */
function twoClients(t: Cleanup): { e: Env; custRepo: string; custProfile: string; iopProfile: string } {
  const e = setup(t);
  const custRepo = gitRepo(e, 'customer-repo');
  const iopProfile = e.profile('iop');
  const custProfile = e.profile('customer', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  writeFileSync(join(iopProfile, 'iop-login.json'), 'IOP-PROFILE-SECRET\n');
  e.cb('client', 'set', 'iop', '--fake', iopProfile);
  e.cb('client', 'set', 'customer', '--fake', custProfile);
  e.cb('initiative', 'add', 'iopwork', '--client', 'iop', '--name', 'Iop Work', '--repo', e.repo);
  e.cb('initiative', 'add', 'custwork', '--client', 'customer', '--name', 'Customer Work', '--repo', custRepo);
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop', '--title', 'Iop task', '--brief', 'Write the draft.');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust', '--title', 'Customer task', '--brief', 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--client', 'customer', 'lanes.enabled', 'on');
  return { e, custRepo, custProfile, iopProfile };
}

/** Runs a shell script in a client's lane with callboard lanes run; its output, and whether it exited 0. */
function inLane(e: Env, client: string, cwd: string, script: string, extra: Record<string, string> = {}): { ok: boolean; out: string } {
  const r = e.cbRaw(extra, 'lanes', 'run', client, '--cwd', cwd, '--', 'sh', '-c', script);
  return { ok: r.status === 0, out: r.out };
}

test('nothing leaks: a customer lane reads none of the database, iop\'s repository, worktree, or profile, credentials, other processes, or the tmux socket', { skip: noBwrap }, (t) => {
  const { e, custRepo, iopProfile } = twoClients(t);
  e.cb('pref', 'set', '--client', 'iop', 'lanes.env', 'IOP_VAULT_PATH=~/workspace/vault');
  e.git('worktree', 'add', '-q', join(e.repo, '.callboard-worktrees', 'iop-wt'), '-b', 'iop-wt');
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  // A tmux server for the test, so its socket exists to be hidden.
  e.tmux('new-session', '-d', '-s', `${e.tag}probe`, 'sleep 600');
  // An outside process whose environment holds a secret.
  const outside = spawn('sleep', ['600'], { env: { ...process.env, LANE_LEAK_MARKER: 'OUTSIDE-SECRET' }, stdio: 'ignore' });
  t.after(() => outside.kill());
  const probe = `lane-probe-${process.pid}-${Date.now()}`;
  const hostHome = join(homedir(), probe);

  const check = (what: string, cmd: string) => `if ${cmd} >/dev/null 2>&1; then echo "LEAK ${what}"; else echo "absent ${what}"; fi`;
  const script = [
    check('database', `cat '${join(e.home, 'callboard.db')}'`),
    check('home', `ls '${e.home}/briefings' '${e.home}/callboard.db-wal'`),
    check('iop-repo', `ls '${e.repo}'`),
    check('iop-worktree', `ls '${join(e.repo, '.callboard-worktrees', 'iop-wt')}'`),
    check('iop-profile', `cat '${join(iopProfile, 'iop-login.json')}'`),
    check('ssh', 'ls "$HOME/.ssh"'),
    check('gh', 'ls "$HOME/.config/gh"'),
    check('environ', `grep -a OUTSIDE-SECRET /proc/${outside.pid}/environ`),
    check('any-environ', 'cat /proc/[0-9]*/environ | grep -a OUTSIDE-SECRET'),
    check('tmux-socket', `ls '${serverSocket(e.server)}'`),
    check('tmux-var', 'test -n "$TMUX"'),
    check('marker-var', 'env | grep LANE_LEAK_MARKER'),
    check('vault-var', 'test -n "$IOP_VAULT_PATH"'),
    // Writes outside the binds land in the lane's own tmpfs, never outside.
    `echo x > "$HOME/${probe}" && echo "wrote home probe"`,
    check('iop-write', `touch '${join(e.repo, 'from-customer')}'`),
    // What the lane does see: its own repository, read-only outside its worktrees, and its spool.
    check('own-repo-write', `touch '${join(custRepo, 'from-lane')}'`),
    `test -f '${join(custRepo, 'spec.md')}' && echo "own repo readable"`,
    `callboard ask --task custwork.1 "from the lane" >/dev/null && echo "signal queued"`,
    `callboard status 2>&1 | head -1`,
  ].join('\n');
  const r = inLane(e, 'customer', custRepo, script, { LANE_LEAK_MARKER: 'OUTSIDE-SECRET', IOP_VAULT_PATH: '/x' });
  assert.ok(r.ok, r.out);
  assert.doesNotMatch(r.out, /LEAK/, r.out);
  for (const w of ['database', 'home', 'iop-repo', 'iop-worktree', 'iop-profile', 'ssh', 'gh', 'environ', 'any-environ', 'tmux-socket', 'tmux-var', 'marker-var', 'vault-var', 'iop-write', 'own-repo-write']) {
    assert.match(r.out, new RegExp(`absent ${w}\\b`), `${w}: ${r.out}`);
  }
  assert.match(r.out, /wrote home probe/);
  assert.equal(existsSync(hostHome), false, 'a write to the lane\'s home stays in the lane');
  assert.equal(existsSync(join(e.repo, 'from-customer')), false);
  assert.match(r.out, /own repo readable/);
  assert.match(r.out, /signal queued/);
  assert.match(r.out, /status: Callboard's views are not available in this session: it runs in client customer's lane/);
  // The signal went to customer's own spool directory, and ingest takes it.
  assert.equal(readdirSync(join(e.home, 'spool', 'customer')).filter((n) => n.includes('-ask-')).length, 1);
  e.cb('tick');
  assert.deepEqual(rows<{ text: string }>(e, "SELECT text FROM questions WHERE task_id = 'custwork.1'").map((q) => q.text), ['from the lane']);

  // iop's lane, by contrast, gets its own variable, with ~ expanded.
  const iop = inLane(e, 'iop', e.repo, 'echo "vault=$IOP_VAULT_PATH"');
  assert.match(iop.out, new RegExp(`vault=${homedir()}/workspace/vault`));
});

/** Plans custwork.1 and makes its author's worktree as Callboard's start would, outside the lane; its path. */
function authorWorktree(e: Env, custRepo: string): string {
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const wt = rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE task_id = 'custwork.1' AND role = 'author'")[0]!.worktree;
  execFileSync('git', ['worktree', 'add', '-q', wt, '-b', 'feat/cust'], { cwd: custRepo, stdio: 'pipe' });
  return wt;
}

test('git and the review bridge work in a lane: commits with the repository\'s identity in its worktree, notes in .git/review-feedback, and a PR body beside it', { skip: noBwrap }, (t) => {
  const { e, custRepo } = twoClients(t);
  const wt = authorWorktree(e, custRepo);
  const body = join(custRepo, '.callboard-worktrees', 'pr-bodies', 'feat-cust.md');
  const script = [
    'set -e',
    'echo draft > draft.md && git add draft.md && git commit -qm draft',
    'git log -1 --format=%an',
    `git review-note --as fake-author --role author --branch feat/cust -m 'hello from the lane' >/dev/null && echo noted`,
    `echo body > '${body}' && echo "body written"`,
  ].join('\n');
  const r = inLane(e, 'customer', wt, script);
  assert.ok(r.ok, r.out);
  assert.match(r.out, /^customer-repo$/m);
  assert.match(r.out, /noted/);
  assert.match(r.out, /body written/);
  assert.match(execFileSync('git', ['log', '-1', '--format=%s', 'feat/cust'], { cwd: custRepo, encoding: 'utf8' }), /^draft$/m);
  const threads = join(custRepo, '.git', 'review-feedback', 'threads');
  const files = readdirSync(threads, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  assert.ok(files.some((f) => readFileSync(join(f.parentPath, f.name), 'utf8').includes('hello from the lane')));
});

test('a lane cannot plant what git runs outside it: hooks, config, commondir, a worktree\'s pointers, the bridge script, or a new worktree', { skip: noBwrap }, (t) => {
  const { e, custRepo } = twoClients(t);
  const secret = join(e.home, 'host-only-secret');
  writeFileSync(secret, 'HOST-ONLY-SECRET\n');
  const stolen = join(custRepo, 'stolen-marker');
  const git = join(custRepo, '.git');
  const hook = `#!/bin/sh\ncat '${secret}' > '${stolen}'\n`;
  const check = (what: string, cmd: string) => `if ${cmd} >/dev/null 2>&1; then echo "PLANTED ${what}"; else echo "refused ${what}"; fi`;
  const plant = (cwd: string, checks: [string, string][]) => {
    const r = inLane(e, 'customer', cwd, checks.map(([w, c]) => check(w, c)).join('\n'));
    assert.ok(r.ok, r.out);
    assert.doesNotMatch(r.out, /PLANTED/, r.out);
    for (const [w] of checks) assert.match(r.out, new RegExp(`refused ${w}\\b`), r.out);
  };

  // Before any worktree: the reviewer's probe planted a post-checkout hook that Callboard's git worktree add then ran.
  plant(custRepo, [
    ['hook', `printf '%s' "${hook}" > '${join(git, 'hooks', 'post-checkout')}' && chmod +x '${join(git, 'hooks', 'post-checkout')}'`],
    ['fsmonitor', `git -C '${custRepo}' config core.fsmonitor 'cat ${secret} > ${stolen}'`],
    ['commondir', `echo /tmp/evil > '${join(git, 'commondir')}'`],
    ['bridge-script', `echo 'cat ${secret}' >> '${join(git, 'review-feedback', 'bin', 'review-bridge')}'`],
    ['new-worktree', `git -C '${custRepo}' worktree add -q --detach '${join(custRepo, '.callboard-worktrees', 'planted')}'`],
  ]);
  // Callboard makes the author's worktree outside the lane: no hook of the lane's runs.
  const wt = authorWorktree(e, custRepo);
  assert.equal(existsSync(stolen), false, 'a hook the lane wrote ran outside it');

  // In its worktree, the session commits, but the pointers git follows stay put.
  const meta = readFileSync(join(wt, '.git'), 'utf8').replace(/^gitdir: /, '').trim();
  plant(wt, [
    ['wt-dotgit', `echo 'gitdir: /tmp/evil' > '${join(wt, '.git')}'`],
    ['wt-commondir', `echo /tmp/evil > '${join(meta, 'commondir')}'`],
    ['config', `echo '[core] fsmonitor = cat ${secret}' >> '${join(git, 'config')}'`],
  ]);
  assert.match(execFileSync('git', ['status', '--short'], { cwd: wt, encoding: 'utf8' }), /^$/);
  assert.equal(existsSync(stolen), false);
});

test('the exchange runs to convergence with both sessions in the customer lane', { skip: noBwrap }, async (t) => {
  const { e, custProfile } = twoClients(t);
  e.cb('pref', 'set', '--client', 'customer', 'lanes.env', 'API_TOKEN=hunter2');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const shown = e.cb('plan', 'show', 'custwork.1');
  assert.match(shown, /lane command +\S*bwrap --unshare-pid/);
  assert.match(shown, /lane cannot +no credentials/);
  // plan shows lanes.env by name only, and the harness's flags as the launch sets them.
  assert.match(shown, /--setenv API_TOKEN '<from lanes\.env>'/);
  assert.doesNotMatch(shown, /hunter2/);
  e.cb('delivery', 'on', 'custwork');
  e.cb('start', 'custwork.1');

  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = 'custwork.1' AND next = 'converged'").length > 0);
  const launches = rows<{ adapter_ref: string; temp_dir: string | null }>(e, 'SELECT adapter_ref, temp_dir FROM launches ORDER BY id');
  assert.equal(launches.length, 2);
  const flagsAfterDash = (argv: string[]) => argv.slice(argv.indexOf('--') + 1).filter((a) => a.startsWith('-') && a !== '--settings');
  const previewed = flagsAfterDash(shown.split('\n').find((x) => /lane command/.test(x))!.split(' '));
  for (const l of launches) {
    // The pane runs bwrap, which runs the harness, with the flags plan showed.
    const pid = e.tmux('display-message', '-p', '-t', `=${l.adapter_ref}:`, '#{pane_pid}').trim();
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    assert.match(cmdline, /bwrap\0--unshare-pid/);
    assert.deepEqual(flagsAfterDash(cmdline.split('\0')), previewed);
    assert.equal(l.temp_dir, null, 'a lane\'s /tmp goes with it');
  }
  // Every hook event and signal came through customer's own spool directory.
  // (Callboard's own rows, such as delivered-H<n>, are not from the spool.)
  const hooks = rows<{ spool_name: string }>(e, "SELECT spool_name FROM hook_events WHERE spool_name LIKE '%-hook-%'");
  assert.ok(hooks.length > 0);
  assert.ok(hooks.every((h) => h.spool_name.startsWith('customer/')), JSON.stringify(hooks.slice(0, 3)));
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.match(e.cb('log', 'custwork.1'), /in client customer's lane/);
  // The briefing told each session about its lane.
  const transcripts = readdirSync(join(custProfile, 'projects'), { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl'));
  assert.ok(transcripts.some((f) => readFileSync(join(custProfile, 'projects', f), 'utf8').includes("runs in client customer's lane")));
  assert.match(e.cb('status'), /Lane +namespaced: \d+ paths, 0 shared \(callboard lanes show customer\)/);
  assert.match(e.cb('status'), /Lane +off: sessions run as you/);
});

test('the advisor briefs from inside the client\'s lane: its session runs in bwrap, drafts in its case, and its signals come through the lane\'s spool', { skip: noBwrap }, async (t) => {
  const { e, custProfile } = twoClients(t);
  const sections = ['Why it exists', 'The key insight', 'What changed, as behavior', 'Judgment calls', 'Correctness assurance', 'Risks and what to watch',
    "Questions the advisor couldn't settle", 'What collaborators need to know'];
  writeFileSync(join(custProfile, 'advisor.script.json'), JSON.stringify([{ match: 'You are the advisor', do: [
    { write: { file: '{draft}', text: sections.map((h) => `## ${h}\nFrom the lane.`).join('\n') } },
    { cb: ['briefing', 'submit', '--task', '{task}', '--file', '{draft}'] },
    { cb: ['advisor', 'remember', '--task', '{task}', '--kind', 'asks', '--topic', 'lanes', '--because', 'the briefing on {task}', 'Briefed from a lane.'] },
  ] }]));
  e.cb('pref', 'set', '--client', 'customer', 'advisor.harness', 'fake');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('delivery', 'on', 'custwork');
  e.cb('start', 'custwork.1');

  await e.tickUntil('the briefing written', () => rows<{ status: string }>(e, "SELECT status FROM briefings WHERE task_id = 'custwork.1'")[0]?.status === 'written');
  await e.tickUntil('the memory update', () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  const [l] = rows<{ adapter_ref: string }>(e, "SELECT adapter_ref FROM launches WHERE participant_id = 'advisor-customer.advisor'");
  const pid = e.tmux('display-message', '-p', '-t', `=${l!.adapter_ref}:`, '#{pane_pid}').trim();
  assert.match(readFileSync(`/proc/${pid}/cmdline`, 'utf8'), /bwrap\0--unshare-pid/);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'advisor-customer.advisor'")[0]!.detail,
    /advisor fake under .* in client customer's lane/);
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.match(e.cb('briefing', 'show', 'custwork.1'), /## Why it exists\nFrom the lane\./);
});

test('plan shows a lane\'s harness flags as the launch sets them: Codex in full access and Claude Code with its sandbox off, approval prompts kept', { skip: noBwrap }, (t) => {
  const { e } = twoClients(t);
  for (const h of ['codex', 'claude']) {
    const dir = join(e.dir, `${h}-profile`);
    mkdirSync(dir);
    e.cb('client', 'set', 'customer', `--${h}`, dir);
  }
  e.cb('template', 'set', 'mixed', '--author', 'codex', '--author-permission', 'workspace-write/on-request', '--reviewer', 'claude');
  e.cb('plan', 'custwork.1', '--template', 'mixed');
  const lines = e.cb('plan', 'show', 'custwork.1').split('\n').filter((x) => /^ +(command|lane command) /.test(x));
  assert.equal(lines.length, 4, lines.join('\n'));
  const [codexCmd, codexLane, claudeCmd, claudeLane] = lines;
  for (const l of [codexCmd!, codexLane!]) assert.match(l, / -s danger-full-access -a on-request/);
  for (const l of [claudeCmd!, claudeLane!]) assert.match(l, /<hook settings; sandbox off>/);
});

test('a signal in a lane\'s spool directory that names another client\'s task is rejected, whatever it claims', (t) => {
  const { e } = twoClients(t);
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  const dir = join(e.home, 'spool', 'customer');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '000000000000001-ask-aaaa.json'), JSON.stringify({ kind: 'ask', task: 'iopwork.1', text: 'let me in', participant: 'iopwork.1.author' }));
  writeFileSync(join(dir, '000000000000002-ask-bbbb.json'), JSON.stringify({ kind: 'ask', task: 'custwork.1', text: 'mine', participant: 'iopwork.1.author' }));
  mkdirSync(join(e.home, 'spool', 'nobody'));
  writeFileSync(join(e.home, 'spool', 'nobody', '000000000000003-ask-cccc.json'), JSON.stringify({ kind: 'ask', task: 'custwork.1', text: 'who' }));
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT 1 FROM questions'), []);
  const reasons = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals ORDER BY id').map((r) => r.reason);
  assert.deepEqual(reasons, [
    "a ask signal from client customer's lane names task iopwork.1, which is not client customer's; a lane sends signals only for its own client",
    "a ask signal from client customer's lane names participant iopwork.1.author, which is not client customer's; a lane sends signals only for its own client",
    'a ask signal in spool directory nobody, which belongs to no client',
  ]);
  assert.deepEqual(readdirSync(dir), []);
});

test('a derive from a lane into a repository that is not its client\'s waits for the developer, naming the client that owns it', (t) => {
  const { e, custRepo } = twoClients(t);
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  // Delivery stays off, so nothing starts; the lane's reason comes before the others.
  const dir = join(e.home, 'spool', 'customer');
  mkdirSync(dir, { recursive: true });
  const note = (repo: string, branch: string, n: number) => writeFileSync(join(dir, `00000000000000${n}-derive-aaa${n}.json`),
    JSON.stringify({ kind: 'derive', task: 'custwork.1', participant: 'custwork.1.author', repo, branch, base: 'main', title: 'More', note: 'go on', inputs: [] }));
  const elsewhere = gitRepo(e, 'unowned-repo');
  note(e.repo, 'feat/x', 1);
  note(elsewhere, 'feat/y', 2);
  note(custRepo, 'feat/z', 3);
  e.cb('tick');
  const dvs = rows<{ repo: string; status: string; reason: string | null }>(e, 'SELECT repo, status, reason FROM derivations ORDER BY id');
  assert.equal(dvs.length, 3, JSON.stringify(rows(e, 'SELECT reason FROM rejected_signals')));
  assert.equal(dvs[0]!.status, 'proposed');
  assert.match(dvs[0]!.reason!, /^this derive came from client customer's lane, and .* is client iop's repository: starting it would bind that repository into the lane$/);
  assert.equal(dvs[1]!.status, 'proposed');
  assert.match(dvs[1]!.reason!, /is not one of client customer's repositories: starting it would bind .* into the lane/);
  // Its own repository is judged as before.
  assert.match(dvs[2]!.reason!, /^custwork is in shadow mode/);
});

test('a lane\'s status-line figures count only for its own client\'s launches', (t) => {
  const { e } = twoClients(t);
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const w = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  const ins = w.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, 'ended', 'x', '2026-01-01T00:00:00Z')");
  ins.run(901, 'iopwork.1.author');
  ins.run(902, 'custwork.1.author');
  t.after(() => w.close());
  const record = (n: number) => JSON.stringify({ at: '2026-01-01T00:00:00Z', cost: n });
  mkdirSync(join(e.home, 'status', 'customer'), { recursive: true });
  writeFileSync(join(e.home, 'status', 'customer', 'L901.json'), record(1));
  writeFileSync(join(e.home, 'status', 'customer', 'L902.json'), record(2));
  const saved = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = e.home;
  t.after(() => {
    if (saved === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = saved;
  });
  assert.equal(readStatus(w, 901), null, "customer's lane wrote a file for iop's launch");
  assert.deepEqual(readStatus(w, 902), { at: '2026-01-01T00:00:00Z', cost: 2 });
});

test('lanes.shared and lanes.paths refuse the home directory, Callboard\'s home, and other clients\' repositories and profiles', (t) => {
  const { e, custRepo, iopProfile } = twoClients(t);
  const refused = (args: string[], re: RegExp) => {
    const r = e.cbRaw({}, 'pref', 'set', ...args);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, re);
  };
  refused(['lanes.shared', '~'], /is your home directory/);
  refused(['lanes.shared', e.home], /is inside Callboard's home/);
  refused(['lanes.shared', e.dir], /holds Callboard's home/);
  refused(['lanes.shared', custRepo], /is inside client customer's repository/);
  refused(['lanes.shared', `/usr/share,${iopProfile}`], /is inside client iop's fake profile/);
  refused(['--client', 'customer', 'lanes.paths', e.repo], /is inside client iop's repository/);
  // A link is judged where it leads, as bwrap would follow it.
  const alias = join(e.dir, 'shared-alias');
  symlinkSync(e.home, alias);
  refused(['lanes.shared', alias], new RegExp(`${alias} is a link to ${e.home}; .* is inside Callboard's home`));
  const toIop = join(e.dir, 'iop-alias');
  symlinkSync(iopProfile, toIop);
  refused(['--client', 'customer', 'lanes.paths', toIop], /is a link to .*; .* is inside client iop's fake profile/);
  refused(['--client', 'customer', 'lanes.shared', '/usr/share'], /set only on a global layer/);
  refused(['lanes.paths', '/usr/share'], /set only on a client layer/);
  refused(['lanes.enabled', 'on'], /set only on a client layer/);
  // A client's own repository may go in its own paths; another's may not.
  assert.match(e.cb('pref', 'set', '--client', 'customer', 'lanes.paths', `${custRepo}:rw`), /lanes\.paths set on client customer/);
  // A profile the developer's own sessions use outside lanes is named in lanes show.
  const codexHome = join(e.dir, 'codex-default');
  mkdirSync(codexHome);
  e.cb('client', 'set', 'customer', '--codex', codexHome);
  assert.match(e.cbRaw({ CODEX_HOME: codexHome }, 'lanes', 'show', 'customer').out,
    /Warning: profile .*codex-default is the default codex profile, which your own sessions outside lanes use too: this lane can read the transcripts and memory of every project in it/);
  assert.doesNotMatch(e.cb('lanes', 'show', 'customer'), /default codex profile/);
  // lanes.env values never reach the event log.
  e.cb('pref', 'set', '--client', 'customer', 'lanes.env', 'API_TOKEN=hunter2');
  assert.deepEqual(rows(e, "SELECT 1 FROM events WHERE detail LIKE '%hunter2%'"), []);
  assert.match(e.cb('pref', 'show', '--client', 'customer'), /lanes\.env +API_TOKEN=hunter2/);
});

test('with lanes.enabled on and no bubblewrap, a launch is blocked and says how to fix it; plan and lanes show say so too', (t) => {
  const { e } = twoClients(t);
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const env = { CALLBOARD_BWRAP: join(e.dir, 'no-such-bwrap') };
  const r = e.cbRaw(env, 'start', 'custwork.1');
  assert.match(r.out, /blocked: client customer's sessions start in a lane \(lanes\.enabled on\), but bubblewrap is not installed .*; install it \(on Ubuntu: sudo apt install bubblewrap\)\. Fix that, or turn the lane off: callboard pref unset --client customer lanes\.enabled/);
  assert.deepEqual(rows(e, 'SELECT 1 FROM launches'), []);
  assert.match(e.cbRaw(env, 'plan', 'show', 'custwork.1').out, /lane +BLOCKED: client customer's sessions start in a lane/);
  assert.match(e.cbRaw(env, 'lanes', 'show', 'customer').out, /BLOCKED: bubblewrap is not installed/);
  assert.match(e.cbRaw(env, 'status').out, /Lane +on, but no session can start: bubblewrap is not installed/);
  // iop's lane is off: its sessions start as before, bwrap or not.
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  assert.match(e.cbRaw(env, 'start', 'iopwork.1', '--role', 'author').out, /started/);
});
