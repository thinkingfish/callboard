// Namespaced lanes: with lanes.enabled on, a workspace's sessions run in a
// bubblewrap lane that cannot read the database, another workspace's
// repositories, worktrees, and profiles, credentials, or the tmux socket;
// the exchange still runs end to end with the fake harness inside one.
// The tests that start bwrap skip, saying why, where it cannot make a
// namespace (no bwrap, or a container or AppArmor that forbids it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bwrapStatus } from '../src/lanes.ts';
import { advance, agentDid, AUTHOR_STD, cbAsync, fakeGh, MEMORY_MAKER, openGate, REVIEWER_STD, ROOT, rows, serverSocket, setup, waitFor, type Cleanup, type Env } from './helpers.ts';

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

/** Two workspaces: iop (in the test's repo) and customer (in a repository of its own), with customer's lane on. */
function twoWorkspaces(t: Cleanup): { e: Env; custRepo: string; custProfile: string; iopProfile: string } {
  const e = setup(t);
  const custRepo = gitRepo(e, 'customer-repo');
  const iopProfile = e.profile('iop');
  const custProfile = e.profile('customer', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  writeFileSync(join(iopProfile, 'iop-login.json'), 'IOP-PROFILE-SECRET\n');
  e.cb('workspace', 'set', 'iop', '--fake', iopProfile);
  e.cb('workspace', 'set', 'customer', '--fake', custProfile);
  e.cb('initiative', 'add', 'iopwork', '--workspace', 'iop', '--name', 'Iop Work', '--repo', e.repo, '--delivery', 'off');
  e.cb('initiative', 'add', 'custwork', '--workspace', 'customer', '--name', 'Customer Work', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop', '--title', 'Iop task', '--brief', 'Write the draft.');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust', '--title', 'Customer task', '--brief', 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.enabled', 'on');
  // Each lane's scratch goes under the test's directory, not /var/tmp.
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  return { e, custRepo, custProfile, iopProfile };
}

/** Where the test's lanes keep their scratch, by workspace and session. */
const scratchLanes = (e: Env) => join(realpathSync(join(e.dir, 'scratch')), 'lanes');
const mode = (p: string) => statSync(p).mode & 0o777;

/** Runs a shell script in a workspace's lane with callboard lanes run; its output, and whether it exited 0. */
function inLane(e: Env, client: string, cwd: string, script: string, extra: Record<string, string> = {}): { ok: boolean; out: string } {
  const r = e.cbRaw(extra, 'lanes', 'run', client, '--cwd', cwd, '--', 'sh', '-c', script);
  return { ok: r.status === 0, out: r.out };
}

test('nothing leaks: a customer lane reads none of the database, iop\'s repository, worktree, or profile, credentials, other processes, or the tmux socket', { skip: noBwrap }, (t) => {
  const { e, custRepo, iopProfile } = twoWorkspaces(t);
  e.cb('pref', 'set', '--workspace', 'iop', 'lanes.env', 'IOP_VAULT_PATH=~/workspace/vault');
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
    // Writes outside the binds land in the lane's own scratch, never outside.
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
  assert.match(r.out, /status: Callboard's views are not available in this session: it runs in workspace customer's lane/);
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

test('a lane\'s /tmp and home are its session\'s own directory on disk, mode 0700, that no other lane sees; the host\'s /tmp is hidden; it goes when the run ends', { skip: noBwrap }, async (t) => {
  const { e, custRepo } = twoWorkspaces(t);
  // The run waits for this file, in customer's toolchain cache, which its lane writes and the test can reach.
  const gate = join(e.home, 'lanes', 'customer', 'cache', 'go');
  const script = `echo t > /tmp/probe && echo h > "$HOME/probe" && echo "tmp entries: $(ls -A /tmp | tr '\\n' ' ')" && while [ ! -e '${gate}' ]; do sleep 0.05; done`;
  const running = cbAsync(e, 'lanes', 'run', 'customer', '--cwd', custRepo, '--', 'sh', '-c', script);
  const name = await waitFor('the run\'s scratch', () => {
    try {
      return readdirSync(join(scratchLanes(e), 'customer')).find((n) => n.startsWith(`${e.tag}run-`));
    } catch {
      return undefined;
    }
  });
  const scratch = join(scratchLanes(e), 'customer', name);
  await waitFor('the lane\'s writes', () => existsSync(join(scratch, 'home', 'probe')));
  // What the lane wrote to /tmp and its home is on disk, in the run's own directory.
  assert.equal(readFileSync(join(scratch, 'tmp', 'probe'), 'utf8'), 't\n');
  assert.equal(readFileSync(join(scratch, 'home', 'probe'), 'utf8'), 'h\n');
  for (const d of [scratch, join(scratch, 'tmp'), join(scratch, 'home'), join(scratchLanes(e), 'customer'), scratchLanes(e)]) assert.equal(mode(d), 0o700, d);
  // Another workspace's lane, and another session of the same workspace, see neither it nor where it lies.
  const hidden = `if ls '${scratch}' >/dev/null 2>&1 || ls '${scratchLanes(e)}' >/dev/null 2>&1; then echo SEEN; else echo hidden; fi; cat /tmp/probe 2>/dev/null || echo "own /tmp"`;
  for (const [client, cwd] of [['iop', e.repo], ['customer', custRepo]] as const) {
    const r = inLane(e, client, cwd, hidden);
    assert.ok(r.ok, r.out);
    assert.match(r.out, /^hidden$/m, `${client}: ${r.out}`);
    assert.match(r.out, /^own \/tmp$/m, `${client}: ${r.out}`);
  }
  writeFileSync(gate, '');
  const r = await running;
  assert.equal(r.status, 0, r.out);
  // Its /tmp held only what it wrote, and the mount point bwrap made for a bind under /tmp (this test's directory):
  // nothing of the host's /tmp, the tmux socket's directory among it.
  const entries = /tmp entries: (.*)/.exec(r.out)![1]!.trim().split(' ').sort();
  assert.deepEqual(entries, ['probe', ...(e.dir.startsWith('/tmp/') ? [e.dir.split('/')[2]!] : [])].sort(), r.out);
  assert.equal(existsSync(scratch), false, 'the run\'s scratch goes when it ends');
});

test('git and the review bridge work in a lane: commits with the repository\'s identity in its worktree, notes in .git/review-feedback, and a PR body beside it', { skip: noBwrap }, (t) => {
  const { e, custRepo } = twoWorkspaces(t);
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
  const { e, custRepo } = twoWorkspaces(t);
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

test('the exchange runs to convergence with both sessions in the customer lane, each with its scratch on disk, removed when it ends', { skip: noBwrap }, async (t) => {
  const { e, custProfile, custRepo } = twoWorkspaces(t);
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.env', 'API_TOKEN=hunter2');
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
  const launches = rows<{ id: number; adapter_ref: string; temp_dir: string | null }>(e, 'SELECT id, adapter_ref, temp_dir FROM launches ORDER BY id');
  assert.equal(launches.length, 2);
  const flagsAfterDash = (argv: string[]) => argv.slice(argv.indexOf('--') + 1).filter((a) => a.startsWith('-') && a !== '--settings');
  const previewed = flagsAfterDash(shown.split('\n').find((x) => /lane command/.test(x))!.split(' '));
  for (const l of launches) {
    // The pane runs bwrap, with its options from the lane's arguments file, which runs the harness with the flags plan showed.
    const pid = e.tmux('display-message', '-p', '-t', `=${l.adapter_ref}:`, '#{pane_pid}').trim();
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    assert.match(cmdline, /bwrap\0--args\x003\0--\0/);
    assert.deepEqual(flagsAfterDash(cmdline.split('\0')), previewed);
    const options = readFileSync(join(l.temp_dir!, 'bwrap.args'), 'utf8');
    assert.ok(options.startsWith('--unshare-pid\0'), options.slice(0, 80));
    assert.match(options, /--setenv\0API_TOKEN\0hunter2\0/, 'the file holds what bwrap sets, lanes.env too');
    assert.equal(statSync(join(l.temp_dir!, 'bwrap.args')).mode & 0o777, 0o600);
    assert.doesNotMatch(cmdline, /hunter2/, 'a lanes.env value is no longer on the command line');
    // Its /tmp and home are its own directory on disk, recorded as its temp files, and what it wrote to /tmp is there.
    assert.equal(l.temp_dir, join(scratchLanes(e), 'customer', l.adapter_ref));
    assert.equal(mode(l.temp_dir!), 0o700);
    const tmp = readdirSync(join(l.temp_dir!, 'tmp'), { recursive: true }).map(String);
    assert.ok(tmp.some((f) => f.endsWith('scratch.bin')), tmp.join(', '));
    assert.ok(shown.includes(`--bind '${scratchLanes(e)}/customer/<session>/tmp' /tmp`), 'plan shows where the session\'s scratch goes');
  }
  // Neither another lane nor the customer lane outside the session sees it.
  for (const [client, cwd] of [['iop', e.repo], ['customer', custRepo]] as const) {
    assert.match(inLane(e, client, cwd, `ls '${launches[0]!.temp_dir}' >/dev/null 2>&1 && echo SEEN || echo hidden`).out, /^hidden$/m);
  }
  // Every hook event and signal came through customer's own spool directory.
  // (Callboard's own rows, such as delivered-H<n>, are not from the spool.)
  const hooks = rows<{ spool_name: string }>(e, "SELECT spool_name FROM hook_events WHERE spool_name LIKE '%-hook-%'");
  assert.ok(hooks.length > 0);
  assert.ok(hooks.every((h) => h.spool_name.startsWith('customer/')), JSON.stringify(hooks.slice(0, 3)));
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.match(e.cb('log', 'custwork.1'), /in workspace customer's lane/);
  // The briefing told each session about its lane: in the first prompt, or in the file it names when it was too long for the command line.
  const transcripts = readdirSync(join(custProfile, 'projects'), { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl'))
    .map((f) => join(custProfile, 'projects', f));
  const files = launches.map((l) => join(e.home, 'briefings', `L${l.id}.md`)).filter((f) => existsSync(f));
  assert.ok([...transcripts, ...files].some((f) => readFileSync(f, 'utf8').includes("runs in workspace customer's lane")));
  assert.match(e.cb('status'), /Lane +namespaced: \d+ paths, 0 shared \(callboard lanes show customer\)/);
  assert.match(e.cb('status'), /Lane +off: sessions run as you/);

  // When a session ends, the next pass removes its scratch; a live one keeps its own.
  const [a, b] = launches.map((l) => ({ adapter_ref: l.adapter_ref, temp_dir: l.temp_dir! })) as [{ adapter_ref: string; temp_dir: string }, { adapter_ref: string; temp_dir: string }];
  e.tmux('kill-session', '-t', `=${a.adapter_ref}`);
  e.cb('tick');
  assert.equal(existsSync(a.temp_dir), false);
  assert.equal(existsSync(b.temp_dir), true);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'scratch-removed'")[0]!.detail, /L\d+'s session ended/);

  // The sweep removes what a crash left, even under a root lanes.scratch has since moved from; another home's it leaves.
  const old = scratchLanes(e);
  const crashed = join(old, 'customer', `${e.tag}custwork-1-author-L99`);
  const otherHome = join(old, 'customer', `${e.tag === 'cb0000-' ? 'cb0001-' : 'cb0000-'}custwork-1-author-L1`);
  for (const d of [crashed, otherHome]) mkdirSync(join(d, 'tmp'), { recursive: true });
  e.tmux('kill-session', '-t', `=${b.adapter_ref}`);
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch2'));
  advance(e, 301_000);
  e.cb('tick');
  assert.equal(existsSync(b.temp_dir), false);
  assert.equal(existsSync(crashed), false);
  assert.equal(existsSync(otherHome), true, 'another home\'s scratch is that home\'s to remove');
});

test('the advisor briefs from inside the workspace\'s lane: its session runs in bwrap, drafts in its case, and its signals come through the lane\'s spool', { skip: noBwrap }, async (t) => {
  const { e, custProfile } = twoWorkspaces(t);
  const sections = ['TL;DR', 'Why it exists', 'The key insight', 'If you run operations', 'Action Items', 'Addendum: validation (optional)'];
  writeFileSync(join(custProfile, 'advisor.script.json'), JSON.stringify([{ match: 'You are the advisor', do: [
    // A test run that writes in the checkout, as the guardrails allow: the lane binds it read-write.
    { write: { file: 'advisor-build.out', text: 'built in the lane' } },
    { write: { file: '{draft}', text: sections.map((h) => `## ${h}\nFrom the lane.`).join('\n') } },
    { write: { file: '{for-docs}', text: ['# Explain lanes', '## The key insight', 'From the lane.', '## The behavior, as users and agents see it', 'From the lane.',
      '## Concepts the docs do not explain', 'None.', '## Readers', 'Operators.'].join('\n') } },
    { cb: ['briefing', 'submit', '--task', '{task}', '--file', '{draft}', '--depth', 'normal', '--docs', '{for-docs}'] },
    { cb: ['advisor', 'propose', '--task', '{task}', '--kind', 'asks', '--topic', 'lanes', '--because', 'the briefing on {task}', 'Briefed from a lane.'] },
  ] }]));
  writeFileSync(join(custProfile, 'memory-maker.script.json'), JSON.stringify(MEMORY_MAKER));
  e.cb('pref', 'set', '--workspace', 'customer', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'customer', 'advisor.standby', '1');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('delivery', 'on', 'custwork');
  e.cb('start', 'custwork.1');

  await e.tickUntil('the briefing written', () => rows<{ status: string }>(e, "SELECT status FROM briefings WHERE task_id = 'custwork.1'")[0]?.status === 'written');
  await e.tickUntil('the memory update', () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  // The advisor proposed and the memory-maker wrote it, each in the lane: their panes run bwrap.
  assert.deepEqual(rows<{ participant_id: string }>(e, 'SELECT l.participant_id FROM advisor_memory_log m JOIN launches l ON l.id = m.launch_id').map((r) => r.participant_id),
    ['advisor-customer-memory.advisor']);
  for (const who of ['advisor-customer.advisor', 'advisor-customer-memory.advisor']) {
    const [l] = rows<{ adapter_ref: string; temp_dir: string; status: string }>(e, 'SELECT adapter_ref, temp_dir, status FROM launches WHERE participant_id = ? ORDER BY id DESC', who);
    assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = ?", who)[0]!.detail, /in workspace customer's lane/, who);
    if (!['started', 'confirmed'].includes(l!.status)) continue;
    const pid = e.tmux('display-message', '-p', '-t', `=${l!.adapter_ref}:`, '#{pane_pid}').trim();
    if (!pid) continue;
    assert.match(readFileSync(`/proc/${pid}/cmdline`, 'utf8'), /bwrap\0--args\x003\0--\0/, who);
    assert.ok(readFileSync(join(l!.temp_dir, 'bwrap.args'), 'utf8').startsWith('--unshare-pid\0'), who);
  }
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'advisor-customer.advisor'")[0]!.detail,
    /advisor fake under .* in workspace customer's lane/);
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.match(e.cb('briefing', 'show', 'custwork.1'), /## Why it exists\nFrom the lane\./);
  const [b] = rows<{ checkout: string }>(e, "SELECT checkout FROM briefings WHERE task_id = 'custwork.1'");
  assert.equal(readFileSync(join(b!.checkout, 'advisor-build.out'), 'utf8'), 'built in the lane');
  // With advisor.standby 1, the lane keeps none: a standby session's lane, fixed at its start, would not hold the next task's checkout.
  assert.deepEqual(rows(e, "SELECT id FROM launches WHERE participant_id NOT IN ('advisor-customer.advisor', 'advisor-customer-memory.advisor') AND participant_id LIKE 'advisor-%'"), []);
  assert.match(e.cb('advisor', 'status', '--workspace', 'customer'), /none kept on standby in its lane/);
  assert.match(rows<{ docs_note: string }>(e, "SELECT docs_note FROM briefings WHERE task_id = 'custwork.1'")[0]!.docs_note, /# Explain lanes/);
});

test('a laned advisor checks an edited PR body it reads from the file Callboard writes it, since advisor item is refused in the lane', { skip: noBwrap }, async (t) => {
  const { e, custProfile, custRepo } = twoWorkspaces(t);
  const sections = ['TL;DR', 'Why it exists', 'The key insight', 'If you run operations', 'Action Items', 'Addendum: validation (optional)'];
  writeFileSync(join(custProfile, 'advisor.script.json'), JSON.stringify([
    { match: 'You are the advisor', do: [
      { write: { file: '{draft}', text: sections.map((h) => `## ${h}\nFrom the lane.`).join('\n') } },
      { cb: ['briefing', 'submit', '--task', '{task}', '--file', '{draft}', '--depth', 'normal', '--no-docs', 'nothing here is new to a reader'] },
    ] },
    { match: '\\(check K1\\)', do: [
      { write: { file: '{findings-file}', text: '- [overstated] What I read: {item-words}' } },
      { cb: ['advisor', 'checked', '{check}', '--file', '{findings-file}'] },
    ] },
  ]));
  const bodies = join(custRepo, '.callboard-worktrees', 'pr-bodies');
  mkdirSync(bodies, { recursive: true });
  writeFileSync(join(custProfile, 'author.script.json'), JSON.stringify([
    ...AUTHOR_STD,
    { match: 'draft the PR body', do: [{ askDoc: { file: join(bodies, 'feat-cust.md'), text: '## Summary\n\nThe author drafted this.\n', question: 'Approve the PR body?' } }] },
  ]));
  e.cb('pref', 'set', '--workspace', 'customer', 'advisor.harness', 'fake');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('delivery', 'on', 'custwork');
  e.cb('start', 'custwork.1');
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'pr-body'").length > 0);

  const mine = join(e.dir, 'mine.md');
  writeFileSync(mine, '## Summary\n\nThe developer says it is fully tested.\n');
  assert.match(e.cb('answer', 'Q1', '--approve', '--body', mine), /\(K1\)/);
  await e.tickUntil('the findings', () => rows(e, "SELECT 1 FROM advisor_checks WHERE id = 1 AND status = 'findings'").length > 0);
  // The prompt names the file, not the read command the lane refuses; the advisor read the edited body and the author's draft from it.
  const [h] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'advisor-check'");
  assert.doesNotMatch(h!.prompt, /callboard advisor item/);
  assert.match(h!.prompt, /\/item-K1\.md, which Callboard wrote for you/);
  const [k] = rows<{ findings: string }>(e, 'SELECT findings FROM advisor_checks WHERE id = 1');
  assert.match(k!.findings, /^- \[overstated\] What I read: .*The developer says it is fully tested\..*The author drafted this\./);
  // The file carries the Action Items of the briefing the approval showed, as advisor item would.
  assert.match(k!.findings, /The author drafted this\..*The briefing's Action Items \(B1\), as the developer saw it when they approved: From the lane\./);
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
});

test('with lanes.enabled on and no bubblewrap, a launch is blocked and says how to fix it; plan and lanes show say so too', (t) => {
  const { e } = twoWorkspaces(t);
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const env = { CALLBOARD_BWRAP: join(e.dir, 'no-such-bwrap') };
  const r = e.cbRaw(env, 'start', 'custwork.1');
  assert.match(r.out, /blocked: workspace customer's sessions start in a lane \(lanes\.enabled on\), but bubblewrap is not installed .*; install it \(on Ubuntu: sudo apt install bubblewrap\)\. Fix that, or turn the lane off: callboard pref unset --workspace customer lanes\.enabled/);
  assert.deepEqual(rows(e, 'SELECT 1 FROM launches'), []);
  assert.match(e.cbRaw(env, 'plan', 'show', 'custwork.1').out, /lane +BLOCKED: workspace customer's sessions start in a lane/);
  assert.match(e.cbRaw(env, 'lanes', 'show', 'customer').out, /BLOCKED: bubblewrap is not installed/);
  assert.match(e.cbRaw(env, 'status').out, /Lane +on, but no session can start: bubblewrap is not installed/);
  // iop's lane is off: its sessions start as before, bwrap or not.
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  assert.match(e.cbRaw(env, 'start', 'iopwork.1', '--role', 'author').out, /started/);
});

test('the writer decides from inside its workspace\'s lane: it reads the workspace\'s repositories, drafts in its directory, and starts a docs task through the lane\'s spool', { skip: noBwrap }, async (t) => {
  const { e, custRepo, custProfile } = twoWorkspaces(t);
  writeFileSync(join(custProfile, 'writer.script.json'), JSON.stringify([{ match: 'labeled docs \\(open', do: [
    { write: { file: '{brief-file}', text: '# Explain the spec\n\nSay what spec.md asks for.\n' } },
    { cb: ['writer', 'task', '{input}', '--brief-file', '{brief-file}', '--repo', custRepo, '--reader', 'an operator who reads the spec'] },
    { cb: ['writer', 'remember', '--kind', 'readers', '--topic', 'operators', '--because', 'idea I1', 'Operators read the spec first.'] },
    // Live until the test has read what its lane binds: an ended session's scratch is removed.
    { gate: 'bound' },
  ] }]));
  e.cb('template', 'set', 'docs', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--workspace', 'customer', 'writer.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'customer', 'writer', 'on');
  e.cb('idea', 'add', 'Explain the spec', '--workspace', 'customer', '--initiative', 'custwork');
  e.cb('idea', 'label', 'I1', 'docs');
  // Another task's checkout, which the workspace's other sessions write: the writer's lane must not.
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const [wt] = rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE id = 'custwork.1.author'");
  execFileSync('git', ['worktree', 'add', '-q', wt!.worktree, '-b', 'feat/cust'], { cwd: custRepo, stdio: 'pipe' });
  // A docs task that reads a separate source repository (--track), outside the workspace's repositories and worktrees.
  const source = gitRepo(e, 'customer-source');
  mkdirSync(join(source, 'gen'));
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'docs/source', '--title', 'Document the source', '--brief', 'Explain it.', '--track', source);
  // Writable paths the workspace's lane names inside its repository and that source: the workspace's other sessions write there, the writer does not.
  mkdirSync(join(custRepo, 'build'));
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.paths', `${join(custRepo, 'build')}:rw\n${source}:rw\n${join(source, 'gen')}:rw`);

  await e.tickUntil('W1 tasked', () => rows<{ status: string }>(e, 'SELECT status FROM writer_inputs WHERE id = 1')[0]?.status === 'tasked');
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.deepEqual(rows<{ brief: string }>(e, "SELECT t.brief FROM tasks t JOIN writer_inputs w ON w.task_id = t.id WHERE w.id = 1").map((r) => r.brief), ['# Explain the spec\n\nSay what spec.md asks for.']);
  await e.tickUntil('the note kept', () => rows(e, 'SELECT 1 FROM writer_notes').length === 1);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'writer-customer.writer'")[0]!.detail, /in workspace customer's lane/);
  const [l] = rows<{ temp_dir: string }>(e, "SELECT temp_dir FROM launches WHERE participant_id = 'writer-customer.writer' ORDER BY id");
  const options = readFileSync(join(l!.temp_dir, 'bwrap.args'), 'utf8').split('\0');
  const bound = (path: string) => options.flatMap((o, i) => (o.startsWith('--') && options[i + 1] === path ? [o] : []));
  // Its directory is its own to write; the workspace's repository is read-only; the other workspace's is not there.
  const [home] = rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE id = 'writer-customer.writer'");
  assert.ok(bound(realpathSync(home!.worktree)).some((o) => /^--bind/.test(o)), 'the writer\'s directory is bound read-write');
  assert.ok(bound(realpathSync(custRepo)).some((o) => /^--ro-bind/.test(o)), 'the workspace\'s repository is bound read-only');
  assert.deepEqual(bound(realpathSync(e.repo)), [], 'the other workspace\'s repository is not bound');
  // Nothing under the workspace's repository is writable: not its git metadata, not another task's checkout or its git directory.
  assert.ok(bound(realpathSync(wt!.worktree)).length > 0 && bound(realpathSync(wt!.worktree)).every((o) => /^--ro-bind/.test(o)), 'the task\'s checkout is bound read-only');
  const writable = options.flatMap((o, i) => (/^--bind(-try)?$/.test(o) ? [options[i + 1]!] : []));
  assert.deepEqual(writable.filter((x) => x === realpathSync(custRepo) || x.startsWith(realpathSync(custRepo) + '/')), []);
  assert.ok(bound(realpathSync(join(custRepo, 'build'))).every((o) => /^--ro-bind/.test(o)), 'lanes.paths :rw inside the repository is read-only for the writer');
  // The tracked source repository, and a configured path inside it, are read-only too, and bound.
  for (const x of [source, join(source, 'gen')]) {
    const flags = bound(realpathSync(x));
    assert.ok(flags.length > 0 && flags.every((o) => /^--ro-bind/.test(o)), `${x}: ${flags.join(' ')}`);
  }
  assert.deepEqual(writable.filter((x) => x === realpathSync(source) || x.startsWith(realpathSync(source) + '/')), []);
  openGate(custProfile, 'bound');
  await e.tickUntil('the idle writer ended', () => rows<{ status: string }>(e, "SELECT status FROM launches WHERE participant_id = 'writer-customer.writer' ORDER BY id")[0]?.status === 'ended');
});

test('park and resume inside a lane: each note comes through the lane\'s spool, and the fresh sessions start in the lane from them', { skip: noBwrap }, async (t) => {
  const e = setup(t);
  const custRepo = gitRepo(e, 'customer-repo');
  const note = (who: string) => ({
    match: 'The developer is parking task[\\s\\S]*callboard handoff-note --task \\S+ --file - <<',
    do: [{ cb: ['handoff-note', '--task', '{task}', '--file', '-'], input: `NOTE-${who}: in the lane\n` }],
  });
  const prof = e.profile('customer', {
    author: [{ match: 'This session resumes your part in task[\\s\\S]*NOTE-author: in the lane', do: [] }, note('author')],
    reviewer: [{ match: 'This session resumes your part in task[\\s\\S]*NOTE-reviewer: in the lane', do: [] }, note('reviewer')],
  });
  e.cb('workspace', 'set', 'customer', '--fake', prof);
  e.cb('initiative', 'add', 'custwork', '--workspace', 'customer', '--name', 'Customer Work', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust', '--title', 'Customer task', '--brief', 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.enabled', 'on');
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('delivery', 'on', 'custwork');
  e.cb('start', 'custwork.1');
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = 'custwork.1' AND status = 'running' AND state = 'idle'").length === 2);

  e.cb('park', 'custwork.1');
  await e.tickUntil('the task parked', () => rows(e, "SELECT 1 FROM tasks WHERE id = 'custwork.1' AND parked_at IS NOT NULL").length);
  // Both notes, each recorded against the launch that sent it from the lane; nothing refused.
  const notes = rows<{ participant_id: string; launch_id: number }>(e, 'SELECT participant_id, launch_id FROM handoff_notes ORDER BY participant_id');
  assert.deepEqual(notes.map((n) => n.participant_id), ['custwork.1.author', 'custwork.1.reviewer']);
  for (const n of notes) assert.equal(n.launch_id, rows<{ id: number }>(e, 'SELECT id FROM launches WHERE participant_id = ? ORDER BY id LIMIT 1', n.participant_id)[0]!.id);
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'parked'")[0]!.detail, /handoff notes from fake-author, fake-reviewer/);
  assert.equal(e.sessions().length, 0);

  e.cb('resume', 'custwork.1');
  for (const role of ['author', 'reviewer']) {
    await e.tickUntil(`the ${role} resumed from its note`, () => agentDid(prof, 'turn-end', { role, detail: /^This session resumes/ }));
    const [l] = rows<{ id: number }>(e, 'SELECT id FROM launches WHERE participant_id = ? ORDER BY id DESC', `custwork.1.${role}`);
    assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND detail LIKE ?", `L${l!.id} %`)[0]!.detail, /in workspace customer's lane/);
  }
});

test('an author in a lane, with no credential, gets its PR opened: Callboard pushes and opens it from outside the lane', { skip: noBwrap }, async (t) => {
  const { e, custRepo, custProfile } = twoWorkspaces(t);
  const gh = fakeGh(e, { origin: 'https://github.com/acme/iop.git' });
  // The customer's repository on the fake GitHub; its pushes go to a bare repository, as the test's own do.
  const origin = 'https://github.com/acme/cust.git';
  const bare = join(e.dir, 'cust-origin.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: custRepo });
  execFileSync('git', ['config', `url.${bare}.pushInsteadOf`, origin], { cwd: custRepo });
  e.env['FAKE_GH_REPO'] = custRepo;
  writeFileSync(join(custProfile, 'author.script.json'), JSON.stringify([
    ...AUTHOR_STD,
    { match: 'draft the PR body', do: [{ askAsPrompted: true }] },
    { match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] },
  ]));
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('delivery', 'on', 'custwork');
  e.cb('start', 'custwork.1');
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'pr-body' AND status = 'open'").length);
  e.cb('answer', 'Q1', 'open it');
  await e.tickUntil('the PR opened', () => rows(e, "SELECT 1 FROM prs WHERE task_id = 'custwork.1'").length);
  const head = execFileSync('git', ['rev-parse', 'feat/cust'], { cwd: custRepo, encoding: 'utf8' }).trim();
  assert.equal(execFileSync('git', ['rev-parse', 'refs/heads/feat/cust'], { cwd: bare, encoding: 'utf8' }).trim(), head);
  assert.ok(gh.calls().some((c) => c.startsWith('pr create --repo acme/cust --base main --head feat/cust ')));
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'custwork.1.author'")[0]?.detail ?? '', /in workspace customer's lane/);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
});
