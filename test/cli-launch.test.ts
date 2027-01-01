// A launch tmux refuses partway, with no tmux server: a stand-in tmux on
// PATH takes new-session and fails the respawn that would start the harness.
// The live launches, and the long briefings that go in a file, are in
// e2e-launch.test.ts and e2e-long-briefs.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, setup } from './helpers.ts';

test('a launch tmux fails partway is recorded failed with its cause, its half-made session is killed, and its briefing file goes', (t) => {
  const e = setup(t);
  const bin = join(e.dir, 'tmux-bin');
  const log = join(e.dir, 'tmux.log');
  mkdirSync(bin);
  // new-session succeeds; the respawn that starts the harness fails; anything else finds no session.
  writeFileSync(join(bin, 'tmux'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${log}'`,
    'case "$*" in',
    '  *new-session*) exit 0 ;;',
    '  *respawn-pane*) echo "create window failed: fork failed: Resource temporarily unavailable" >&2; exit 1 ;;',
    '  *) echo "error connecting to /tmp/cb-no-such/stub (No such file or directory)" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  // Long enough to go in a file, as e2e-long-briefs.test.ts's.
  const brief = Array.from({ length: 400 }, (_, i) => `Requirement ${i + 1}: keep every line of this brief in the briefing.`).join('\n');
  const task = basicInitiative(e, { profileDir: e.profile('acme'), brief });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');

  const out = e.cbRaw({}, 'start', task, '--force').out;
  assert.match(out, /demo\.1\.author: failed: .*create window failed: fork failed: Resource temporarily unavailable/);
  const [l] = rows<{ id: number; status: string; cause: string; adapter_ref: string }>(e, 'SELECT id, status, cause, adapter_ref FROM launches');
  assert.equal(l!.status, 'failed');
  assert.match(l!.cause, /create window failed/);
  assert.equal(rows<{ status: string }>(e, "SELECT status FROM participants WHERE id = 'demo.1.author'")[0]!.status, 'failed');
  // The session tmux made before the failure is killed by its exact name.
  assert.match(readFileSync(log, 'utf8'), new RegExp(`kill-session -t =${l!.adapter_ref}\\n`));
  // Nothing will read the briefing file it wrote, so it is removed.
  const file = join(e.home, 'briefings', `L${l!.id}.md`);
  assert.match(e.cb('log', task), new RegExp(`briefing \\(\\d+ bytes\\) in ${file.replaceAll('.', '\\.')}`));
  assert.ok(!existsSync(file));
  assert.match(e.cb('log', task), new RegExp(`L${l!.id} author: .*create window failed`));
});

/** A tmux on PATH that takes new-session and fails the respawn that would start the harness: the worktree is made, no session starts. */
function failingTmux(e: ReturnType<typeof setup>): void {
  const bin = join(e.dir, 'tmux-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tmux'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *new-session*) exit 0 ;;',
    '  *respawn-pane*) echo "create window failed" >&2; exit 1 ;;',
    '  *) echo "error connecting to /tmp/cb-no-such/stub (No such file or directory)" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
}

test('planning a role that failed prints the command that retries only it; a role that had not failed gets none (I524)', (t) => {
  const e = setup(t);
  failingTmux(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  assert.doesNotMatch(e.cb('plan', task, '--template', 'fakepair'), /callboard retry/);
  e.cbRaw({}, 'start', task, '--role', 'reviewer', '--force');
  assert.equal(rows<{ status: string }>(e, "SELECT status FROM participants WHERE id = 'demo.1.reviewer'")[0]!.status, 'failed');
  // The failed role is left as it is, so nothing is said of it.
  assert.doesNotMatch(e.cb('plan', task, '--template', 'fakepair', '--role', 'author'), /callboard retry/);
  const out = e.cb('plan', task, '--template', 'fakepair', '--role', 'reviewer');
  assert.match(out, /callboard retry demo\.1\.reviewer$/m);
  assert.doesNotMatch(out, /callboard retry demo\.1\.author/);
});

test('a new branch starts from the base\'s tip on origin, fetched at start, when the local base is behind it; the local base is left as it is (I238)', (t) => {
  const e = setup(t);
  failingTmux(e);
  // origin is a repository on this machine; another clone of it moves its main on, as merged PRs do.
  const origin = join(e.dir, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', e.repo, origin], { stdio: 'ignore' });
  e.git('remote', 'add', 'origin', origin);
  e.git('fetch', '-q', 'origin');
  const other = join(e.dir, 'other');
  execFileSync('git', ['clone', '-q', origin, other], { stdio: 'ignore' });
  const merged = (file: string) => {
    writeFileSync(join(other, file), `${file}\n`);
    for (const a of [['add', file], ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', `Merge ${file}`], ['push', '-q', 'origin', 'HEAD:main']]) {
      execFileSync('git', a, { cwd: other, stdio: 'ignore' });
    }
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: other, encoding: 'utf8' }).trim();
  };
  const localMain = e.git('rev-parse', 'main');
  const first = merged('one.md');
  e.git('fetch', '-q', 'origin');
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const plan = e.cb('plan', task, '--template', 'fakepair', '--role', 'author');

  // Merged after the plan: the start fetches it.
  const second = merged('two.md');
  const out = e.cbRaw({}, 'start', task, '--force').out;
  assert.equal(e.git('rev-parse', 'feat/demo'), second, 'the branch holds every PR merged on origin');
  assert.equal(e.git('rev-parse', 'main'), localMain, 'the local base is not moved');
  assert.match(plan, new RegExp(`Branch feat/demo in .*: new: starts from origin/main at ${first.slice(0, 10)}, as origin was last fetched; local main is 1 commit behind it\\. Callboard fetches origin first when it starts\\n`));
  assert.match(out, new RegExp(`demo\\.1\\.author: failed: .*; branch feat/demo started from origin/main at ${second.slice(0, 10)}; local main is 2 commits behind it and was left as it is`));
  assert.doesNotMatch(e.git('config', '--list'), /^branch\.feat\/demo\./m, 'the branch does not track origin/main');
  assert.match(e.cb('log', task), new RegExp(`feat/demo started from origin/main at ${second.slice(0, 10)}`));
});

test('a new branch starts from the local base when origin cannot be fetched, or when the local base has commits origin lacks (I238)', (t) => {
  const e = setup(t);
  failingTmux(e);
  const origin = join(e.dir, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', e.repo, origin], { stdio: 'ignore' });
  e.git('remote', 'add', 'origin', origin);
  e.git('fetch', '-q', 'origin');
  writeFileSync(join(e.repo, 'local.md'), 'local\n');
  e.git('add', 'local.md');
  e.git('commit', '-qm', 'Local only');
  const localMain = e.git('rev-parse', 'main');
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  // origin is gone: the start says so, and uses what it has.
  rmSync(origin, { recursive: true, force: true });
  const out = e.cbRaw({}, 'start', task, '--force').out;
  assert.match(out, new RegExp(`branch feat/demo started from main at ${localMain.slice(0, 10)}; Callboard could not fetch origin \\([^)]*\\); main has commits origin/main lacks, so the branch starts from main`));
  assert.equal(e.git('rev-parse', 'feat/demo'), localMain);
});

test('the start\'s fetch writes origin\'s ref only, whatever fetch mapping origin has: a local base mapped from origin is not moved (review round 1, finding 1)', (t) => {
  const e = setup(t);
  failingTmux(e);
  const origin = join(e.dir, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', e.repo, origin], { stdio: 'ignore' });
  e.git('remote', 'add', 'origin', origin);
  // origin's main moves on; the local main has a commit of its own; and origin's fetch mapping would force it onto the local main.
  const other = join(e.dir, 'other');
  execFileSync('git', ['clone', '-q', origin, other], { stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'merged'], { cwd: other, stdio: 'ignore' });
  execFileSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: other, stdio: 'ignore' });
  e.git('commit', '-q', '--allow-empty', '-m', 'local only');
  const localMain = e.git('rev-parse', 'main');
  e.git('checkout', '-q', '--detach');
  e.git('config', '--add', 'remote.origin.fetch', '+refs/heads/main:refs/heads/main');
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cbRaw({}, 'start', task, '--force');
  assert.equal(e.git('rev-parse', 'main'), localMain, 'the local main keeps its own commit');
  assert.equal(e.git('rev-parse', 'origin/main'), execFileSync('git', ['rev-parse', 'HEAD'], { cwd: other, encoding: 'utf8' }).trim(), 'origin/main was fetched');
});

test('a launch a pass starts waits for a slow fetch without holding the pass, and starts from the base as fetched', async (t) => {
  const e = setup(t);
  failingTmux(e);
  const origin = join(e.dir, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', e.repo, origin], { stdio: 'ignore' });
  e.git('remote', 'add', 'origin', origin);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  // The launch waits for memory, so a pass starts it. origin's main moves on meanwhile.
  e.memory({ available: 1 });
  e.cb('start', task);
  const tip = execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit-tree', '-p', 'main', '-m', 'merged', 'main^{tree}'], { cwd: origin, encoding: 'utf8' }).trim();
  execFileSync('git', ['update-ref', 'refs/heads/main', tip], { cwd: origin });
  e.memory({ available: 8 });
  // A git whose fetch waits until the test lets it go.
  const gate = join(e.dir, 'fetch-open');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(e.dir, 'git-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ "$1" = fetch ] && while [ ! -e '${gate}' ]; do sleep 0.05; done\nexec '${real}' "$@"\n`, { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '50';
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.deepEqual(rows<{ reason: string }>(e, 'SELECT reason FROM launch_waits').map((r) => r.reason), ['fetching origin/main, which has not answered yet']);
  assert.doesNotMatch(e.cb('attention'), /waiting: memory/);
  writeFileSync(gate, '');
  await e.tickUntil('the launch', () => rows(e, 'SELECT 1 FROM launches').length);
  assert.equal(e.git('rev-parse', 'feat/demo'), tip);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'launch-unwaited'").length, 1);
});
