// Namespaced lanes: with lanes.enabled on, a client's sessions run in a
// bubblewrap lane that cannot read the database, another client's
// repositories, worktrees, and profiles, credentials, or the tmux socket;
// the exchange still runs end to end with the fake harness inside one.
// The tests that start bwrap skip, saying why, where it cannot make a
// namespace (no bwrap, or a container or AppArmor that forbids it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bwrapStatus } from '../src/lanes.ts';
import { readStatus } from '../src/agents.ts';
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

/** Two clients: iop (in the test's repo) and customer (in a repository of its own), with customer's lane on. */
function twoClients(t: Cleanup): { e: Env; custRepo: string; custProfile: string; iopProfile: string } {
  const e = setup(t);
  const custRepo = gitRepo(e, 'customer-repo');
  const iopProfile = e.profile('iop');
  const custProfile = e.profile('customer', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  writeFileSync(join(iopProfile, 'iop-login.json'), 'IOP-PROFILE-SECRET\n');
  e.cb('client', 'set', 'iop', '--fake', iopProfile);
  e.cb('client', 'set', 'customer', '--fake', custProfile);
  e.cb('initiative', 'add', 'iopwork', '--client', 'iop', '--name', 'Iop Work', '--repo', e.repo, '--delivery', 'off');
  e.cb('initiative', 'add', 'custwork', '--client', 'customer', '--name', 'Customer Work', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop', '--title', 'Iop task', '--brief', 'Write the draft.');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust', '--title', 'Customer task', '--brief', 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--client', 'customer', 'lanes.enabled', 'on');
  // Each lane's scratch goes under the test's directory, not /var/tmp.
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  return { e, custRepo, custProfile, iopProfile };
}

/** Where the test's lanes keep their scratch, by client and session. */
const scratchLanes = (e: Env) => join(realpathSync(join(e.dir, 'scratch')), 'lanes');
const mode = (p: string) => statSync(p).mode & 0o777;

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

test('a lane\'s /tmp and home are its session\'s own directory on disk, mode 0700, that no other lane sees; the host\'s /tmp is hidden; it goes when the run ends', { skip: noBwrap }, async (t) => {
  const { e, custRepo } = twoClients(t);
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
  // Another client's lane, and another session of the same client, see neither it nor where it lies.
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

test('lanes.scratch refuses a directory lanes see: a system directory, a repository, a shared path, or one holding your home', (t) => {
  const { e, custRepo } = twoClients(t);
  const refused = (dir: string, why: RegExp) => {
    const r = e.cbRaw({}, 'pref', 'set', 'lanes.scratch', dir);
    assert.notEqual(r.status, 0, `${dir}: ${r.out}`);
    assert.match(r.out, why, dir);
  };
  refused('/usr/local/scratch', /system directory every lane sees/);
  refused(join(custRepo, 'scratch'), /inside client customer's repository/);
  refused(join(e.home, 'scratch'), /inside Callboard's home/);
  refused('/home', /holds it/);
  const shared = join(e.dir, 'shared');
  mkdirSync(shared);
  e.cb('pref', 'set', 'lanes.shared', shared);
  refused(join(shared, 'scratch'), /inside a path every lane sees \(lanes\.shared\)/);
  assert.match(e.cbRaw({}, 'pref', 'set', '--client', 'customer', 'lanes.scratch', join(e.dir, 'x')).out, /set only on a global layer/);
});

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

test('the exchange runs to convergence with both sessions in the customer lane, each with its scratch on disk, removed when it ends', { skip: noBwrap }, async (t) => {
  const { e, custProfile, custRepo } = twoClients(t);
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
  assert.match(e.cb('log', 'custwork.1'), /in client customer's lane/);
  // The briefing told each session about its lane: in the first prompt, or in the file it names when it was too long for the command line.
  const transcripts = readdirSync(join(custProfile, 'projects'), { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl'))
    .map((f) => join(custProfile, 'projects', f));
  const files = launches.map((l) => join(e.home, 'briefings', `L${l.id}.md`)).filter((f) => existsSync(f));
  assert.ok([...transcripts, ...files].some((f) => readFileSync(f, 'utf8').includes("runs in client customer's lane")));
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

test('the advisor briefs from inside the client\'s lane: its session runs in bwrap, drafts in its case, and its signals come through the lane\'s spool', { skip: noBwrap }, async (t) => {
  const { e, custProfile } = twoClients(t);
  const sections = ['Why it exists', 'The key insight', 'What changed, as behavior', 'Judgment calls', 'Correctness assurance', 'Risks and what to watch',
    "Questions the advisor couldn't settle", 'What collaborators need to know'];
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
  e.cb('pref', 'set', '--client', 'customer', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--client', 'customer', 'advisor.standby', '1');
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
    assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = ?", who)[0]!.detail, /in client customer's lane/, who);
    if (!['started', 'confirmed'].includes(l!.status)) continue;
    const pid = e.tmux('display-message', '-p', '-t', `=${l!.adapter_ref}:`, '#{pane_pid}').trim();
    if (!pid) continue;
    assert.match(readFileSync(`/proc/${pid}/cmdline`, 'utf8'), /bwrap\0--args\x003\0--\0/, who);
    assert.ok(readFileSync(join(l!.temp_dir, 'bwrap.args'), 'utf8').startsWith('--unshare-pid\0'), who);
  }
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'advisor-customer.advisor'")[0]!.detail,
    /advisor fake under .* in client customer's lane/);
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.match(e.cb('briefing', 'show', 'custwork.1'), /## Why it exists\nFrom the lane\./);
  const [b] = rows<{ checkout: string }>(e, "SELECT checkout FROM briefings WHERE task_id = 'custwork.1'");
  assert.equal(readFileSync(join(b!.checkout, 'advisor-build.out'), 'utf8'), 'built in the lane');
  // With advisor.standby 1, the lane keeps none: a standby session's lane, fixed at its start, would not hold the next task's checkout.
  assert.deepEqual(rows(e, "SELECT id FROM launches WHERE participant_id NOT IN ('advisor-customer.advisor', 'advisor-customer-memory.advisor') AND participant_id LIKE 'advisor-%'"), []);
  assert.match(e.cb('advisor', 'status', '--client', 'customer'), /none kept on standby in its lane/);
  assert.match(rows<{ docs_note: string }>(e, "SELECT docs_note FROM briefings WHERE task_id = 'custwork.1'")[0]!.docs_note, /# Explain lanes/);
});

test('a laned advisor checks an edited PR body it reads from the file Callboard writes it, since advisor item is refused in the lane', { skip: noBwrap }, async (t) => {
  const { e, custProfile, custRepo } = twoClients(t);
  const sections = ['Why it exists', 'The key insight', 'What changed, as behavior', 'Judgment calls', 'Correctness assurance', 'Risks and what to watch',
    "Questions the advisor couldn't settle", 'What collaborators need to know'];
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
  e.cb('pref', 'set', '--client', 'customer', 'advisor.harness', 'fake');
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
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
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

test('the writer decides from inside its client\'s lane: it reads the client\'s repositories, drafts in its directory, and starts a docs task through the lane\'s spool', { skip: noBwrap }, async (t) => {
  const { e, custRepo, custProfile } = twoClients(t);
  writeFileSync(join(custProfile, 'writer.script.json'), JSON.stringify([{ match: 'labeled docs \\(open', do: [
    { write: { file: '{brief-file}', text: '# Explain the spec\n\nSay what spec.md asks for.\n' } },
    { cb: ['writer', 'task', '{input}', '--brief-file', '{brief-file}', '--repo', custRepo, '--reader', 'an operator who reads the spec'] },
    { cb: ['writer', 'remember', '--kind', 'readers', '--topic', 'operators', '--because', 'idea I1', 'Operators read the spec first.'] },
    // Live until the test has read what its lane binds: an ended session's scratch is removed.
    { gate: 'bound' },
  ] }]));
  e.cb('template', 'set', 'docs', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--client', 'customer', 'writer.harness', 'fake');
  e.cb('pref', 'set', '--client', 'customer', 'writer', 'on');
  e.cb('idea', 'add', 'Explain the spec', '--client', 'customer', '--initiative', 'custwork');
  e.cb('idea', 'label', 'I1', 'docs');
  // Another task's checkout, which the client's other sessions write: the writer's lane must not.
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  const [wt] = rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE id = 'custwork.1.author'");
  execFileSync('git', ['worktree', 'add', '-q', wt!.worktree, '-b', 'feat/cust'], { cwd: custRepo, stdio: 'pipe' });
  // A docs task that reads a separate source repository (--track), outside the client's repositories and worktrees.
  const source = gitRepo(e, 'customer-source');
  mkdirSync(join(source, 'gen'));
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'docs/source', '--title', 'Document the source', '--brief', 'Explain it.', '--track', source);
  // Writable paths the client's lane names inside its repository and that source: the client's other sessions write there, the writer does not.
  mkdirSync(join(custRepo, 'build'));
  e.cb('pref', 'set', '--client', 'customer', 'lanes.paths', `${join(custRepo, 'build')}:rw\n${source}:rw\n${join(source, 'gen')}:rw`);

  await e.tickUntil('W1 tasked', () => rows<{ status: string }>(e, 'SELECT status FROM writer_inputs WHERE id = 1')[0]?.status === 'tasked');
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.deepEqual(rows<{ brief: string }>(e, "SELECT t.brief FROM tasks t JOIN writer_inputs w ON w.task_id = t.id WHERE w.id = 1").map((r) => r.brief), ['# Explain the spec\n\nSay what spec.md asks for.']);
  await e.tickUntil('the note kept', () => rows(e, 'SELECT 1 FROM writer_notes').length === 1);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'writer-customer.writer'")[0]!.detail, /in client customer's lane/);
  const [l] = rows<{ temp_dir: string }>(e, "SELECT temp_dir FROM launches WHERE participant_id = 'writer-customer.writer' ORDER BY id");
  const options = readFileSync(join(l!.temp_dir, 'bwrap.args'), 'utf8').split('\0');
  const bound = (path: string) => options.flatMap((o, i) => (o.startsWith('--') && options[i + 1] === path ? [o] : []));
  // Its directory is its own to write; the client's repository is read-only; the other client's is not there.
  const [home] = rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE id = 'writer-customer.writer'");
  assert.ok(bound(realpathSync(home!.worktree)).some((o) => /^--bind/.test(o)), 'the writer\'s directory is bound read-write');
  assert.ok(bound(realpathSync(custRepo)).some((o) => /^--ro-bind/.test(o)), 'the client\'s repository is bound read-only');
  assert.deepEqual(bound(realpathSync(e.repo)), [], 'the other client\'s repository is not bound');
  // Nothing under the client's repository is writable: not its git metadata, not another task's checkout or its git directory.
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
  e.cb('client', 'set', 'customer', '--fake', prof);
  e.cb('initiative', 'add', 'custwork', '--client', 'customer', '--name', 'Customer Work', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust', '--title', 'Customer task', '--brief', 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--client', 'customer', 'lanes.enabled', 'on');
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
    assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND detail LIKE ?", `L${l!.id} %`)[0]!.detail, /in client customer's lane/);
  }
});

test('an author in a lane, with no credential, gets its PR opened: Callboard pushes and opens it from outside the lane', { skip: noBwrap }, async (t) => {
  const { e, custRepo, custProfile } = twoClients(t);
  const gh = fakeGh(e, 'https://github.com/acme/iop.git');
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
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND participant_id = 'custwork.1.author'")[0]?.detail ?? '', /in client customer's lane/);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
});
