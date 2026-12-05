// A test home claims its tag when it is made (test/tmux-server.ts), so no
// two homes hold one tag at once, in one run or in runs side by side: they
// would share a tmux server and session names. These tests claim in a tmux
// directory of their own (TMUX_TMPDIR), never the machine's.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, tempDir } from './helpers.ts';
import { claimFile, claimHolder, claimTag, releaseTag, runHolds, tagOf } from './tmux-server.ts';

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

test('a tag is held by one directory at a time, and only its holder, or the run holding it, lets go of it', (t) => {
  ownClaims(t);
  const base = tempDir(t);
  const [a, b] = [join(base, 'cb-run-1', 'cb-e2e-a'), join(base, 'cb-run-2', 'cb-e2e-b')];
  const tag = 'cb0f0f-';
  assert.ok(claimTag(tag, a), 'the first claim holds');
  assert.equal(claimTag(tag, b), false, 'a second is refused while the first stands');
  assert.equal(claimHolder(tag), a);
  releaseTag(tag, b);
  releaseTag(tag, join(base, 'cb-run-2'));
  assert.equal(claimHolder(tag), a, 'neither another home nor another run lets go of it');
  assert.ok(runHolds(tag, join(base, 'cb-run-1')), 'the run whose home holds it holds it');
  assert.equal(runHolds(tag, join(base, 'cb-run-2')), false, 'another run does not');
  releaseTag(tag, a);
  assert.equal(claimHolder(tag), null, 'the holder lets go of it');
  assert.ok(runHolds(tag, join(base, 'cb-run-2')), 'a tag no home claims is any run\'s that used it');
  assert.ok(claimTag(tag, b), 'and another home may claim it then');
  releaseTag(tag, join(base, 'cb-run-2'));
  assert.equal(claimHolder(tag), null, 'a run\'s sweep lets go of its homes\' claims');
  // A claim being made names no directory yet: it is no run's to sweep, and no home's to let go of.
  writeFileSync(claimFile(tag), '');
  assert.equal(runHolds(tag, join(base, 'cb-run-1')), false);
  releaseTag(tag, base);
  assert.equal(claimHolder(tag), '');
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
