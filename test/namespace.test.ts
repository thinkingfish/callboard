// Namespaced lanes, the pure parts: the bwrap command's mount order, the
// lanes.* preferences, the refusals of paths a lane must not see, and the
// harnesses' own sandboxes inside a lane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  type Bind, bwrapArgs, bwrapOptions, checkLaneEnv, KEYRING_SOCKET, laneArgsText, checkScratchRoot, checkLanePaths, laneArgv, laneDirName, laneRefusal, maskLaneEnv, normalizeBinds, parseLanePaths, within,
} from '../src/core/lanes.ts';
import { maskedValue, ONLY_ON, prefKey, resolvePrefs, valueOf } from '../src/core/prefs.ts';
import { buildLaunch, type LaunchSpec } from '../src/adapters/harness.ts';
import { briefing } from '../src/core/prompts.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { tempDir } from './helpers.ts';
import { noSockets } from './sockets.ts';
import { createServer } from 'node:net';
import { keyringStatus } from '../src/lanes.ts';

test('within: a path is within itself and its parents, never a sibling with a longer name', () => {
  assert.ok(within('/a/b', '/a/b'));
  assert.ok(within('/a/b/c', '/a/b'));
  assert.ok(within('/a/b/c', '/a/b/'));
  assert.ok(within('/x', '/'));
  assert.ok(!within('/a/bc', '/a/b'));
  assert.ok(!within('/a', '/a/b'));
});

test('binds mount parents first; a path named twice is bound once, read-write if either asks', () => {
  const binds: Bind[] = [
    { path: '/w/repo/sub', mode: 'rw', source: 'client' },
    { path: '/w/repo', mode: 'ro', source: 'tracked' },
    { path: '/w/repo', mode: 'rw', source: 'repository' },
    { path: '/w/repo-other', mode: 'ro', source: 'shared' },
    { path: '/w', mode: 'ro', source: 'shared' },
  ];
  const n = normalizeBinds(binds);
  assert.deepEqual(n.map((b) => [b.at, b.mode]), [['/w', 'ro'], ['/w/repo', 'rw'], ['/w/repo-other', 'ro'], ['/w/repo/sub', 'rw']]);
});

test('a read-only bind inside a read-write one stays, mounted after it: a worktree\'s .git file stays read-only in a worktree the lane writes', () => {
  const n = normalizeBinds([
    { path: '/w/repo/.callboard-worktrees/a/.git', mode: 'ro', source: 'git' },
    { path: '/w/repo/.callboard-worktrees/a', mode: 'rw', source: 'worktree' },
    { path: '/w/repo', mode: 'ro', source: 'repository' },
  ]);
  assert.deepEqual(n.map((b) => [b.at, b.mode]), [['/w/repo', 'ro'], ['/w/repo/.callboard-worktrees/a', 'rw'], ['/w/repo/.callboard-worktrees/a/.git', 'ro']]);
  const args = bwrapArgs([{ path: '/real/tools', mode: 'ro', source: 'shared' }, { path: '/home/u/tools', link: '/real/tools', mode: 'ro', source: 'shared' }], '/home/u', '/var/tmp/s', {}, '/', ['x']).join(' ');
  assert.match(args, /--ro-bind \/real\/tools \/real\/tools /);
  assert.match(args, /--symlink \/real\/tools \/home\/u\/tools /);
});

test('the bwrap command: system first, then a new /dev and /proc, /tmp and home from the session\'s scratch on disk, then the binds, the variables, and the command', () => {
  const args = bwrapArgs([
    { path: '/usr', mode: 'ro', source: 'system', optional: true },
    { path: '/bin', link: 'usr/bin', mode: 'ro', source: 'system' },
    { path: '/tmp/run/repo', mode: 'rw', source: 'repository', optional: true },
    { path: '/cb/spool/cust', at: '/cb/spool', mode: 'rw', source: 'spool' },
    { path: '/home/u/.cargo/bin', mode: 'ro', source: 'shared', optional: true },
  ], '/home/u', '/var/tmp/cb/lanes/cust/s1', { B: '2', A: '1' }, '/tmp/run/repo', ['claude', '--x']);
  const s = args.join(' ');
  assert.ok(s.startsWith('--unshare-pid --unshare-ipc --die-with-parent --ro-bind-try /usr /usr --symlink usr/bin /bin --dev /dev --proc /proc '
    + '--bind /var/tmp/cb/lanes/cust/s1/tmp /tmp --bind /var/tmp/cb/lanes/cust/s1/home /home/u '), s);
  assert.doesNotMatch(s, /--tmpfs/, 'nothing a session writes is held in memory');
  // Binds come after the /tmp and home they lie in, or those would hide them.
  assert.ok(s.indexOf('--bind-try /tmp/run/repo /tmp/run/repo') > s.indexOf(' /tmp --bind'));
  assert.ok(s.indexOf('--ro-bind-try /home/u/.cargo/bin') > s.indexOf(' /home/u '));
  // The spool is the workspace's own directory, bound where the spool is; it must exist, so no -try.
  assert.match(s, / --bind \/cb\/spool\/cust \/cb\/spool /);
  assert.ok(s.endsWith('--setenv A 1 --setenv B 2 --chdir /tmp/run/repo -- claude --x'), s);
});

test('the pane runs bwrap with its options from the lane\'s arguments file, so its command does not grow with what the lane binds', () => {
  const argv = laneArgv('/usr/bin/bwrap', '/var/tmp/s/bwrap.args', ['claude', '--x']);
  assert.deepEqual(argv, ['sh', '-c', 'f=$1; shift; exec env -i TERM="${TERM:-xterm-256color}" "$0" --args 3 -- "$@" 3<"$f"', '/usr/bin/bwrap', '/var/tmp/s/bwrap.args', 'claude', '--x']);
  // A workspace with many worktrees: four binds each, each naming two long paths.
  const many: Bind[] = [];
  for (let i = 0; i < 200; i++) {
    const wt = `/home/u/workspace/a-rather-long-repository-name/.callboard-worktrees/task-number-${i}-author`;
    many.push({ path: wt, mode: 'rw', source: 'worktree', optional: true }, { path: `${wt}/.git`, mode: 'ro', source: 'git', optional: true });
  }
  const options = bwrapOptions(many, '/home/u', '/var/tmp/s', { TOKEN: 'v' }, '/r');
  assert.ok(laneArgsText(options).length > 30_000, 'the options are far past what tmux takes on a command line');
  assert.equal(laneArgv('/usr/bin/bwrap', '/var/tmp/s/bwrap.args', ['claude']).join(' ').length < 200, true);
  // The file holds the options, NUL-ended, and not the command; plan's line is the same options with the command after --.
  assert.ok(laneArgsText(['--chdir', '/r']) === '--chdir\0/r\0');
  assert.ok(!options.includes('--') && options.at(-2) === '--chdir');
  assert.deepEqual(bwrapArgs(many, '/home/u', '/var/tmp/s', { TOKEN: 'v' }, '/r', ['claude']), [...options, '--', 'claude']);
  assert.throws(() => laneArgsText(['a\0b']), /NUL/);
});

test('a workspace directory name is the workspace name when it is plain, and hex otherwise, so no two workspaces share one', () => {
  assert.equal(laneDirName('customer'), 'customer');
  assert.equal(laneDirName('a.b-c_d'), 'a.b-c_d');
  assert.equal(laneDirName('../x'), `_${Buffer.from('../x').toString('hex')}`);
  assert.equal(laneDirName('_x'), `_${Buffer.from('_x').toString('hex')}`);
  assert.notEqual(laneDirName('ab'), laneDirName(`_${Buffer.from('ab').toString('hex')}`));
});

test('lanes.shared and lanes.paths: absolute paths or ~, read-only unless a workspace path asks for :rw', () => {
  assert.deepEqual(parseLanePaths('~/.cargo/bin, /opt/x:rw\n/y:ro'), [{ path: '~/.cargo/bin', mode: 'ro' }, { path: '/opt/x', mode: 'rw' }, { path: '/y', mode: 'ro' }]);
  assert.equal(checkLanePaths('lanes.paths', '~/.ssh-cust, ~/notes:rw', { rw: true }), '~/.ssh-cust\n~/notes:rw');
  assert.throws(() => checkLanePaths('lanes.shared', '~/notes:rw', { rw: false }), /every lane sees these paths read-only/);
  assert.throws(() => checkLanePaths('lanes.shared', 'relative/dir', { rw: false }), /not an absolute path/);
  assert.throws(() => checkLanePaths('lanes.shared', ' , ', { rw: false }), /one or more paths/);
});

test('lanes.scratch: one absolute directory, or one under ~', () => {
  assert.equal(checkScratchRoot(' /mnt/scratch '), '/mnt/scratch');
  assert.equal(checkScratchRoot('~/scratch'), '~/scratch');
  assert.throws(() => checkScratchRoot('scratch'), /not an absolute path/);
  assert.throws(() => checkScratchRoot('/a,/b'), /one directory/);
  assert.throws(() => checkScratchRoot('  '), /pref unset lanes.scratch/);
});

test('lanes.env: NAME=value lines; the lane\'s own variables are refused; readers see only the names', () => {
  assert.equal(checkLaneEnv('IOP_VAULT_PATH=~/workspace/vault\nTOKEN=abc=def'), 'IOP_VAULT_PATH=~/workspace/vault\nTOKEN=abc=def');
  for (const bad of ['HOME=/x', 'CALLBOARD_TASK=x', 'CODEX_HOME=/x', 'TMPDIR=/x']) assert.throws(() => checkLaneEnv(bad), /set by Callboard in every lane/);
  assert.throws(() => checkLaneEnv('1BAD=x'), /not a variable name/);
  assert.throws(() => checkLaneEnv('A=1\nA=2'), /names A twice/);
  assert.equal(maskLaneEnv('A=secret\nB=x'), 'A, B (values shown only in your own callboard pref show --workspace <workspace>)');
  assert.doesNotMatch(maskedValue('lanes.env', 'TOKEN=hunter2'), /hunter2/);
});

test('a lane refuses the home directory, its parents, and anything holding or inside a forbidden path', () => {
  const o = { home: '/home/u', forbidden: [{ path: '/home/u/.local/share/callboard', what: "Callboard's home" }, { path: '/home/u/w/iop', what: "workspace iop's repository" }] };
  assert.match(laneRefusal('/home/u', o)!, /is your home directory/);
  assert.match(laneRefusal('/home', o)!, /or holds it/);
  assert.match(laneRefusal('/', o)!, /or holds it/);
  assert.match(laneRefusal('/home/u/.local/share', o)!, /holds Callboard's home/);
  assert.match(laneRefusal('/home/u/.local/share/callboard/spool', o)!, /is inside Callboard's home/);
  assert.match(laneRefusal('/home/u/w', o)!, /holds workspace iop's repository/);
  assert.match(laneRefusal('/home/u/w/iop/sub', o)!, /is inside workspace iop's repository/);
  assert.equal(laneRefusal('/home/u/.cargo/bin', o), null);
  assert.equal(laneRefusal('/home/u/w/iop2', o), null);
});

test('lanes preferences: enabled is per workspace and off by default; shared is global; paths and env are per workspace', () => {
  assert.equal(valueOf(resolvePrefs([]), 'lanes.enabled'), 'off');
  assert.deepEqual(ONLY_ON['lanes.enabled']!.layers, ['client']);
  assert.deepEqual(ONLY_ON['lanes.shared']!.layers, ['global']);
  assert.deepEqual(ONLY_ON['lanes.paths']!.layers, ['client']);
  assert.deepEqual(ONLY_ON['lanes.env']!.layers, ['client']);
  assert.deepEqual(ONLY_ON['lanes.scratch']!.layers, ['global']);
  assert.equal(valueOf(resolvePrefs([]), 'lanes.scratch'), null, 'unset, the scratch goes under /var/tmp/callboard-<uid>');
  assert.equal(prefKey('lanes.enabled').check(' on '), 'on');
  assert.throws(() => prefKey('lanes.enabled').check('yes'), /on or off/);
});

const SPEC: LaunchSpec = {
  launchId: 7, participantId: 't.1.author', taskId: 't.1', harness: 'claude', model: '', permissionMode: 'workspace-write/on-request',
  worktree: '/w/repo', repoRoot: '/w/repo', profile: '/p', sessionId: 's', briefing: 'hi', briefingFile: null,
  callboardBin: '/cb/bin/callboard', callboardHome: '/cb', tmpDir: '/tmp',
};

test('in a lane, the harnesses\' own sandboxes are off and their approval prompts stay; outside one, nothing changes', () => {
  const codexOut = buildLaunch({ ...SPEC, harness: 'codex' }).argv;
  assert.deepEqual(codexOut.slice(codexOut.indexOf('-s'), codexOut.indexOf('-s') + 4), ['-s', 'workspace-write', '-a', 'on-request']);
  const codexIn = buildLaunch({ ...SPEC, harness: 'codex', lane: true }).argv;
  assert.deepEqual(codexIn.slice(codexIn.indexOf('-s'), codexIn.indexOf('-s') + 4), ['-s', 'danger-full-access', '-a', 'on-request']);
  assert.equal(codexIn.filter((a) => a === '-s').length, 1);
  const bare = buildLaunch({ ...SPEC, harness: 'codex', permissionMode: '', lane: true }).argv;
  assert.deepEqual(bare.slice(bare.indexOf('-s'), bare.indexOf('-s') + 2), ['-s', 'danger-full-access']);
  assert.ok(!bare.includes('-a'), 'the profile\'s approval policy applies');

  const settings = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1]!) as { sandbox?: { enabled: boolean } };
  assert.deepEqual(settings(buildLaunch({ ...SPEC, lane: true }).argv).sandbox, { enabled: false });
  assert.equal(settings(buildLaunch(SPEC).argv).sandbox, undefined);
  const claudeIn = buildLaunch({ ...SPEC, lane: true }).argv;
  assert.equal(claudeIn[claudeIn.indexOf('--permission-mode') + 1], 'workspace-write/on-request');
});

test('a briefing in a lane says what the lane allows; outside one it says nothing about lanes', () => {
  const t = { taskId: 'c.1', title: 'T', initiative: 'I', goal: '', branch: 'b', base: 'main', brief: 'x', prefs: resolvePrefs([]), journal: false };
  const p = { role: 'author' as const, agentName: 'a', worktree: '/w', context: [] };
  assert.doesNotMatch(briefing(t, p), /lane/i);
  const inLane = briefing({ ...t, lane: { client: 'customer' } }, p);
  assert.match(inLane, /Your lane:\n- This session runs in workspace customer's lane/);
  assert.match(inLane, /ask the developer with callboard ask --task c\.1/);
});

/** Whether a process ends within ms: the shell signals the proxy and exits without waiting for it. */
function goneWithin(pid: number, ms: number): boolean {
  const end = Date.now() + ms;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    if (Date.now() > end) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
}

test("a lane that needs the keyring starts a D-Bus proxy that passes only the secret service, waits for its socket, and ends it with the session", (t) => {
  if (noSockets(t)) return;
  const keyring = { proxy: '/usr/bin/xdg-dbus-proxy', socket: '/var/tmp/s/tmp/callboard-keyring.bus', bus: 'unix:path=/run/user/1000/bus' };
  const argv = laneArgv('/usr/bin/bwrap', '/var/tmp/s/bwrap.args', ['agy', '-i', 'x'], keyring);
  assert.deepEqual(argv.slice(0, 2), ['sh', '-c']);
  assert.deepEqual(argv.slice(3), ['/usr/bin/bwrap', '/var/tmp/s/bwrap.args', '/usr/bin/xdg-dbus-proxy', '/var/tmp/s/tmp/callboard-keyring.bus', 'unix:path=/run/user/1000/bus', 'agy', '-i', 'x']);
  assert.equal(KEYRING_SOCKET, '/tmp/callboard-keyring.bus', 'the socket is in the lane\'s own /tmp');
  // Run the shell with stand-ins: a proxy that makes its socket and logs its arguments, and a bwrap that logs what it runs.
  const dir = tempDir(t);
  const log = join(dir, 'log');
  const proxy = join(dir, 'proxy');
  writeFileSync(proxy, `#!/bin/sh\necho "proxy $* in $(pwd)" >> ${log}\necho $$ > ${join(dir, 'pid')}\nexec node -e "require('net').createServer().listen(process.argv[1]); setTimeout(() => {}, 30000)" "$2"\n`, { mode: 0o755 });
  const bwrap = join(dir, 'bwrap');
  writeFileSync(bwrap, `#!/bin/sh\n[ -S ${join(dir, 'bus')} ] && echo "socket ready" >> ${log}\necho "bwrap $*" >> ${log}\nexit 7\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'args'), '');
  const r = spawnSync(argv[0]!, [argv[1]!, argv[2]!, bwrap, join(dir, 'args'), proxy, join(dir, 'bus'), 'unix:path=/nowhere', 'agy', '-i', 'x'], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 7, 'the pane ends with the harness\'s status');
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  // In its socket's directory, given the socket's bare name, which keeps the socket's address short.
  assert.deepEqual(lines, [`proxy unix:path=/nowhere bus --filter --talk=org.freedesktop.secrets in ${dir}`, 'socket ready', 'bwrap --args 3 -- agy -i x']);
  assert.ok(goneWithin(Number(readFileSync(join(dir, 'pid'), 'utf8')), 5000), 'the proxy is gone with the session');
  // A proxy that never makes its socket: the session does not start, and the pane says why.
  writeFileSync(proxy, `#!/bin/sh\necho $$ > ${join(dir, 'pid2')}\nexec sleep 30\n`, { mode: 0o755 });
  const r2 = spawnSync(argv[0]!, [argv[1]!, argv[2]!, bwrap, join(dir, 'args'), proxy, join(dir, 'bus2'), 'unix:path=/nowhere', 'agy'], { encoding: 'utf8', timeout: 20_000 });
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /the keyring proxy .* did not start/);
  assert.ok(goneWithin(Number(readFileSync(join(dir, 'pid2'), 'utf8')), 5000), 'the proxy that made no socket is ended');
});

const realProxy = spawnSync('sh', ['-c', 'command -v xdg-dbus-proxy'], { encoding: 'utf8' }).stdout.trim();

test("the keyring proxy makes its socket in a lane's scratch whose path is longer than a socket's address can be", { skip: realProxy ? false : 'xdg-dbus-proxy is not installed' }, (t) => {
  if (noSockets(t)) return;
  // A scratch under a long root, for a workspace and session with long names: the socket's path is past the 108 bytes of a Unix socket's address.
  const dir = join(tempDir(t), 'scratch', 'lanes', 'a-workspace-with-a-long-name', 'cbabcdef-advisor-a-workspace-with-a-long-name-advisor-L12345', 'tmp');
  mkdirSync(dir, { recursive: true });
  const socket = join(dir, basename(KEYRING_SOCKET));
  assert.ok(Buffer.byteLength(socket) > 108, socket);
  const ready = join(dir, 'ready');
  const bwrap = join(dir, 'bwrap');
  writeFileSync(bwrap, `#!/bin/sh\n[ -S ${socket} ] && : > ${ready}\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'args'), '');
  const argv = laneArgv(bwrap, join(dir, 'args'), ['agy'], { proxy: realProxy, socket, bus: 'unix:path=/nowhere' });
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(ready), 'the socket was there when the lane started');
});

test("the keyring's session bus is read as D-Bus reads an address: escaped, a list tried in order, and reached only where something listens", async (t) => {
  if (noSockets(t)) return;
  const dir = tempDir(t);
  const proxy = join(dir, 'xdg-dbus-proxy');
  writeFileSync(proxy, '#!/bin/sh\n', { mode: 0o755 });
  // A bus that listens, at a name D-Bus escapes (a space is %20 in an address).
  const live = join(dir, 'live bus');
  const server = createServer((c) => c.destroy());
  await new Promise<void>((done) => server.listen(live, done));
  const abstract = `cb-test-bus-${process.pid}-${Date.now()}`;
  const abs = createServer((c) => c.destroy());
  await new Promise<void>((done) => abs.listen(`\0${abstract}`, done));
  t.after(() => {
    server.close();
    abs.close();
  });
  // A socket file left behind by a bus that is gone: nothing listens on it.
  const stale = join(dir, 'stale-bus');
  spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(stale)}, () => process.kill(process.pid, 'SIGKILL'))`]);
  assert.ok(existsSync(stale), 'the stale socket file is there');
  const status = (address: string | undefined, runtime?: string) => {
    const saved = { ...process.env };
    try {
      process.env['CALLBOARD_DBUS_PROXY'] = proxy;
      if (address === undefined) delete process.env['DBUS_SESSION_BUS_ADDRESS'];
      else process.env['DBUS_SESSION_BUS_ADDRESS'] = address;
      if (runtime) process.env['XDG_RUNTIME_DIR'] = runtime;
      return keyringStatus();
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  };
  const escaped = `unix:path=${join(dir, 'live%20bus')}`;
  assert.deepEqual(status(escaped), { proxy, bus: escaped });
  // A list with an address that answers, or one Callboard cannot try, goes to the proxy whole: D-Bus falls back through it, the proxy too.
  const list = `unix:path=${join(dir, 'missing')};${escaped},guid=0123`;
  assert.deepEqual(status(list), { proxy, bus: list });
  const mixed = `tcp:host=127.0.0.1,port=1;${escaped}`;
  assert.deepEqual(status(mixed), { proxy, bus: mixed });
  // And so it is what the lane's shell hands the proxy.
  const argv = laneArgv('/usr/bin/bwrap', '/s/bwrap.args', ['agy'], { ...(status(mixed) as { proxy: string; bus: string }), socket: '/s/tmp/k.bus' });
  assert.equal(argv[7], mixed);
  assert.deepEqual(status(`unix:abstract=${abstract}`), { proxy, bus: `unix:abstract=${abstract}` });
  // None answers: refused, naming what each address gave.
  const refused = status(`unix:path=${stale};unix:path=${join(dir, 'missing')}`);
  assert.ok('problem' in refused, JSON.stringify(refused));
  assert.equal(refused.problem, `the D-Bus session bus that DBUS_SESSION_BUS_ADDRESS names is not there (nothing listens at ${stale}; no socket at ${join(dir, 'missing')}), and agy reads its login from your keyring over it; run Callboard's watcher from your desktop session, or set DBUS_SESSION_BUS_ADDRESS for it`);
  // With no address, unset or empty alike, the bus is $XDG_RUNTIME_DIR/bus, tried, and named to the proxy escaped.
  const runtime = join(dir, 'run time');
  mkdirSync(runtime);
  const own = createServer((c) => c.destroy());
  await new Promise<void>((done) => own.listen(join(runtime, 'bus'), done));
  t.after(() => own.close());
  const fallback = `unix:path=${join(dir, 'run%20time', 'bus')}`;
  assert.deepEqual(status(undefined, runtime), { proxy, bus: fallback });
  assert.deepEqual(status('', runtime), { proxy, bus: fallback });
  // An address of another transport is the proxy's to reach, as Callboard cannot try it; with a dead socket before it, the list still goes whole.
  assert.deepEqual(status('tcp:host=localhost,port=1'), { proxy, bus: 'tcp:host=localhost,port=1' });
  assert.deepEqual(status(`unix:path=${stale};tcp:host=localhost,port=1`), { proxy, bus: `unix:path=${stale};tcp:host=localhost,port=1` });
});
