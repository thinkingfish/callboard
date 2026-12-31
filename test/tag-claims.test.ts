// A test home claims its tag when it is made (test/tmux-server.ts), so no
// two homes hold one tag at once, in one run or in runs side by side: they
// would share a tmux server and session names. These tests claim in a tmux
// directory of their own (TMUX_TMPDIR), never the machine's.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, freeHomeDir, tempDir } from './helpers.ts';
import { claimFile, claimHolder, claimTag, holdingTag, releaseTag, serverSocket, sweepRun, tagOf, testServer } from './tmux-server.ts';
import { noSockets } from './sockets.ts';

/** Claims made in this test go to a tmux directory of its own. */
function ownClaims(t: TestContext): string {
  const tmux = tempDir(t);
  const was = process.env['TMUX_TMPDIR'];
  process.env['TMUX_TMPDIR'] = tmux;
  t.after(() => {
    if (was === undefined) delete process.env['TMUX_TMPDIR'];
    else process.env['TMUX_TMPDIR'] = was;
  });
  return tmux;
}

/** n directory paths under base, none made yet, whose homes (<dir>/home) all hash to one tag. */
function sameTag(base: string, n: number): string[] {
  const dirs = [join(base, 'd0')];
  const tag = tagOf(join(dirs[0]!, 'home'));
  for (let i = 1; dirs.length < n; i++) {
    const d = join(base, `d${i}`);
    if (tagOf(join(d, 'home')) === tag) dirs.push(d);
  }
  return dirs;
}

/** A directory path under base, not made yet, whose home (<dir>/home) does not hash to this tag: two paths can share one by chance. */
function differentTag(base: string, tag: string): string {
  for (let i = 0; ; i++) {
    const d = join(base, `cb-e2e-b${i || ''}`);
    if (tagOf(join(d, 'home')) !== tag) return d;
  }
}

test('a tag is held by one directory at a time, and only its holder, or the run holding it, lets go of it', (t) => {
  ownClaims(t);
  const base = tempDir(t);
  const [run1, run2] = [join(base, 'cb-run-1'), join(base, 'cb-run-2')];
  const [a, b] = [join(run1, 'cb-e2e-a'), join(run2, 'cb-e2e-b')];
  const tag = 'cb0f0f-';
  assert.ok(claimTag(tag, a), 'the first claim holds');
  assert.equal(claimTag(tag, b), false, 'a second is refused while the first stands');
  assert.equal(claimHolder(tag), a);
  releaseTag(tag, b);
  releaseTag(tag, run2);
  assert.equal(claimHolder(tag), a, 'neither another home nor another run lets go of it');
  const seen: (string | null)[] = [];
  assert.ok(holdingTag(tag, run1, (home) => void seen.push(home)), 'the run whose home holds it holds it');
  assert.equal(holdingTag(tag, run2, (home) => void seen.push(home)), false, 'another run does not');
  assert.deepEqual([...seen], [a], 'and is told which of its homes claims it');
  assert.equal(claimHolder(tag), a, 'holding a home\'s claim leaves it');
  releaseTag(tag, a);
  assert.equal(claimHolder(tag), null, 'the holder lets go of it');
  assert.ok(holdingTag(tag, run2, (home) => {
    seen.push(home);
    assert.equal(claimHolder(tag), run2, 'a tag no home claims is claimed for the run while it holds it');
    assert.equal(claimTag(tag, a), false, 'so no home can take it meanwhile');
  }));
  assert.deepEqual(seen, [a, null]);
  assert.equal(claimHolder(tag), null, 'and let go of after');
  assert.ok(claimTag(tag, b), 'another home may claim it then');
  releaseTag(tag, run2);
  assert.equal(claimHolder(tag), null, 'a run\'s sweep lets go of its homes\' claims');
  // A claim being made names no directory yet: it is no run's to sweep, and no home's to let go of.
  writeFileSync(claimFile(tag), '');
  assert.equal(holdingTag(tag, run1, () => assert.fail('held a claim being made')), false);
  releaseTag(tag, base);
  assert.equal(claimHolder(tag), '');
});

test('a home cannot claim a tag while a run\'s sweep kills the server named for it', (t) => {
  ownClaims(t);
  const base = tempDir(t);
  const root = join(base, 'cb-run-1');
  mkdirSync(root);
  const other = join(base, 'cb-run-2', 'cb-e2e-b');
  // One tag no home claims any more, and one a home of the run still claims.
  const [free, held] = ['cb0f10-', 'cb0f11-'];
  writeFileSync(join(root, 'tags.txt'), `${free}\n${held}\n`);
  assert.ok(claimTag(held, join(root, 'cb-e2e-a')));
  const tried: Record<string, boolean> = {};
  sweepRun(root, { beforeKill: (tag) => (tried[tag] = claimTag(tag, other)) });
  assert.deepEqual(tried, { [free]: false, [held]: false }, 'a claim arriving between the sweep\'s look and its kill is refused');
  assert.equal(claimHolder(free), null);
  assert.equal(claimHolder(held), null, 'the sweep let go of its home\'s claim');
  assert.ok(claimTag(free, other), 'once the sweep is done, another home may take either');
  releaseTag(free, other);
});

/** How long a releaser waits for its go file before it gives up and exits 3, should the test never open it. */
const RELEASER_WAIT_MS = 120_000;

/**
 * Runs a release of a tag in a process of its own: it writes
 * `<marks>/<name>-start`, and once it has read the claim,
 * `<marks>/<name>-read`, then waits for `<marks>/<name>-go` before acting
 * on it. Resolves with its exit status. A test that ends before opening the
 * gate, a failure say, kills the process and waits for it to go.
 */
function releaser(t: TestContext, env: NodeJS.ProcessEnv, marks: string, name: string, tag: string, within: string): Promise<number | null> {
  const script = `
    import { existsSync, writeFileSync } from 'node:fs';
    const { releaseTag } = await import(${JSON.stringify(join(ROOT, 'test', 'tmux-server.ts'))});
    const mark = (m) => writeFileSync(${JSON.stringify(marks)} + '/' + ${JSON.stringify(name)} + '-' + m, '');
    mark('start');
    const end = Date.now() + ${RELEASER_WAIT_MS};
    releaseTag(${JSON.stringify(tag)}, ${JSON.stringify(within)}, { afterRead: () => {
      mark('read');
      while (!existsSync(${JSON.stringify(join(marks, `${name}-go`))})) {
        if (Date.now() > end) process.exit(3);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    } });
  `;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { env, stdio: 'ignore' });
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  });
  return exited;
}

async function until(what: string, pred: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('two sweeps of one orphaned run never remove the claim a new home made once the first let go', async (t) => {
  const tmux = ownClaims(t);
  const base = tempDir(t);
  const marks = tempDir(t);
  const orphan = join(base, 'cb-run-1');
  const live = join(base, 'cb-run-2', 'cb-e2e-b');
  const tag = 'cb0f12-';
  assert.ok(claimTag(tag, join(orphan, 'cb-e2e-a')));
  const env = { ...process.env, TMUX_TMPDIR: tmux };
  const at = (m: string) => existsSync(join(marks, m));
  // The first sweep reads the orphan's claim and pauses before removing it ...
  const first = releaser(t, env, marks, 'first', tag, orphan);
  await until('the first sweep to read the claim', () => at('first-read'));
  // ... while the second starts, and would read the same claim.
  const second = releaser(t, env, marks, 'second', tag, orphan);
  await until('the second sweep to start', () => at('second-start'));
  await until('the second sweep to read the claim, or a second for it to try', () => at('second-read'), 1_000).catch(() => {});
  writeFileSync(join(marks, 'first-go'), '');
  assert.equal(await first, 0);
  assert.equal(claimHolder(tag), null, 'the first sweep let go of the orphan\'s claim');
  // A new home claims the tag before the second sweep goes on.
  assert.ok(claimTag(tag, live));
  writeFileSync(join(marks, 'second-go'), '');
  assert.equal(await second, 0);
  assert.equal(claimHolder(tag), live, 'the new home still holds its claim');
  releaseTag(tag, live);
});

test('a home whose tag cannot be claimed leaves no directory, and the failure is the claim\'s', (t) => {
  const tmux = ownClaims(t);
  const base = tempDir(t);
  // A file where the claims directory belongs: no claim can be made there, whoever runs this (root writes a read-only directory).
  writeFileSync(join(tmux, `callboard-test-tags-${process.getuid?.() ?? 0}`), '');
  let made = '';
  assert.throws(() => freeHomeDir(new Set(), () => (made = mkdtempSync(join(base, 'cb-e2e-')))), { code: 'EEXIST' });
  assert.ok(made, 'a directory was made');
  assert.ok(!existsSync(made), 'and is gone');
});

test('a claim whose record cannot be written whole is not made: none is left naming part of a path', { skip: !existsSync('/usr/bin/prlimit') && 'needs prlimit (util-linux)' }, (t) => {
  const tmux = ownClaims(t);
  const tag = 'cb0f13-';
  const dir = join(tempDir(t), 'cb-run-1', 'cb-e2e-a');
  // Files this process writes may hold 8 bytes: the first write of the record stops there, and the next fails.
  const script = `
    const { claimTag } = await import(${JSON.stringify(join(ROOT, 'test', 'tmux-server.ts'))});
    try {
      process.stdout.write(String(claimTag(${JSON.stringify(tag)}, ${JSON.stringify(dir)})));
    } catch (e) {
      process.stdout.write(e.code);
    }
  `;
  const r = spawnSync('/usr/bin/prlimit', ['--fsize=8:8', process.execPath, '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { env: { ...process.env, TMUX_TMPDIR: tmux }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'EFBIG', 'the claim failed');
  assert.equal(claimHolder(tag), null, 'and left no claim');
  assert.ok(claimTag(tag, dir), 'so the tag is free to claim');
  releaseTag(tag, dir);
});

test('of eight processes that make homes hashing to one tag at once, exactly one takes the tag, and each other a tag of its own', async (t) => {
  const tmux = ownClaims(t);
  const base = tempDir(t);
  const dirs = sameTag(base, 8);
  const tag = tagOf(join(dirs[0]!, 'home'));
  // Each process makes its home in its own directory of the eight first, then where freeHomeDir would.
  const script = `
    import { mkdirSync, mkdtempSync } from 'node:fs';
    import { join } from 'node:path';
    const { freeHomeDir } = await import(${JSON.stringify(join(ROOT, 'test', 'helpers.ts'))});
    const tries = [process.env.TRY_DIR];
    const got = freeHomeDir(new Set(), () => {
      const d = tries.shift();
      if (!d) return mkdtempSync(join(process.env.CALLBOARD_TEST_TMP, 'cb-e2e-'));
      mkdirSync(d);
      return d;
    });
    process.stdout.write(JSON.stringify(got));
  `;
  const env = { ...process.env, TMUX_TMPDIR: tmux, CALLBOARD_TEST_TMP: base };
  const runs = dirs.map((d) => new Promise<{ dir: string; tag: string }>((ok, fail) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { env: { ...env, TRY_DIR: d }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('exit', (code) => (code === 0 ? ok(JSON.parse(out) as { dir: string; tag: string }) : fail(new Error(`exited ${code}: ${err}`))));
  }));
  const got = await Promise.all(runs);
  t.after(() => got.forEach((g) => releaseTag(g.tag, g.dir)));
  const holders = got.filter((g) => g.tag === tag);
  assert.equal(holders.length, 1, `homes holding ${tag}: ${holders.map((g) => g.dir).join(', ')}`);
  assert.equal(claimHolder(tag), holders[0]!.dir, 'the one claim names its directory');
  assert.equal(new Set(got.map((g) => g.tag)).size, 8, 'every home holds a tag of its own');
  for (const g of got) assert.equal(claimHolder(g.tag), g.dir);
});

test('a home does not take a tag whose tmux server runs on with its socket file gone', (t) => {
  if (noSockets(t)) return;
  let pid = 0;
  t.after(() => void (pid && process.kill(pid, 'SIGKILL')));
  ownClaims(t);
  const base = tempDir(t);
  const taken = join(base, 'cb-e2e-a');
  const tag = tagOf(join(taken, 'home'));
  const free = differentTag(base, tag);
  const r = spawnSync('tmux', ['-L', testServer(tag), 'new-session', '-d', '-P', '-F', '#{pid}', 'cat'], { encoding: 'utf8' });
  assert.match(r.stdout, /^[1-9]\d*\n$/, r.stderr);
  pid = Number(r.stdout);
  // As a cleanup of /tmp leaves it: Callboard would find tmux unreachable at that path for as long as the server runs.
  rmSync(serverSocket(testServer(tag)));
  const tries = [taken, free];
  const got = freeHomeDir(new Set(), () => {
    const d = tries.shift()!;
    mkdirSync(d);
    return d;
  });
  t.after(() => releaseTag(got.tag, got.dir));
  assert.equal(got.dir, free);
  assert.ok(!existsSync(taken));
  assert.equal(claimHolder(tag), null, 'and its claim was let go of');
});
