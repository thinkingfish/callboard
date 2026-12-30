// CI's runner setup (.github/setup-runner.sh) against stand-ins for sudo,
// apt-get, tmux, and the lane tools: which apt sources it depends on, and
// what it says when a package the suite needs cannot be had. The stand-in
// apt-get reads the sources the real one would: every file under /etc/apt,
// the runner image's third-party ones included, unless its options name
// Ubuntu's alone. And whether it builds tmux: only when no cache gave one that
// runs, with the packages only a build needs. The stand-in curl serves a
// release that make "builds" into a script.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { tempDir } from './base.ts';

const ROOT = join(import.meta.dirname, '..');

const APT_GET = `#!/bin/sh
list= parts= command= packages=
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift; case "$1" in Dir::Etc::sourcelist=*) list=\${1#*=} ;; Dir::Etc::sourceparts=*) parts=\${1#*=} ;; esac ;;
    -*) ;;
    *) if [ -z "$command" ]; then command=$1; else packages="$packages $1"; fi ;;
  esac
  shift
done
sources="ubuntu microsoft"
if [ "$list" = /etc/apt/sources.list.d/ubuntu.sources ] && [ "$parts" = /dev/null ]; then sources=ubuntu; fi
if [ "$command" = update ]; then
  for s in $sources; do
    if [ "$s" = "$FAKE_REFUSED" ]; then echo "E: The repository '$s noble InRelease' is no longer signed." >&2; exit 100; fi
  done
fi
for p in $packages; do
  echo "$p" >> "$FAKE_INSTALLED"
  if [ "$p" = "$FAKE_MISSING" ]; then echo "E: Unable to locate package $p" >&2; exit 100; fi
done
`;

const RUNS = '#!/bin/sh\necho tmux 3.6\n';

/** A release whose build installs `built` as tmux, as the tarball curl would fetch. */
function release(dir: string, built: string): string {
  const src = join(dir, 'tmux-3.6');
  mkdirSync(src);
  writeFileSync(join(src, 'tmux'), built, { mode: 0o755 });
  writeFileSync(join(src, 'configure'), '#!/bin/sh\nto=${1#--prefix=}/bin\nprintf "all:\\ninstall:\\n\\tmkdir -p $to\\n\\tcp tmux $to/tmux\\n" > Makefile\n', { mode: 0o755 });
  const tar = join(dir, 'tmux.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', tar, '-C', dir, 'tmux-3.6']).status, 0);
  return tar;
}

/**
 * Runs the setup with one source refusing the update, or one package that no
 * source has. `cached` is the tmux a cache restored (one that runs, unless
 * given; null for none), and `built` what a build makes.
 */
function runSetup(t: TestContext, fails: { source?: 'ubuntu' | 'microsoft'; pkg?: string; cached?: string | null; built?: string } = {}) {
  const dir = tempDir(t);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: 0o755 });
  };
  put(join(dir, 'bin/apt-get'), APT_GET);
  put(join(dir, 'bin/sudo'), '#!/bin/sh\nexec env "$@"\n');
  for (const tool of ['sysctl', 'bwrap', 'xdg-dbus-proxy']) put(join(dir, 'bin', tool), '#!/bin/sh\nexit 0\n');
  if (fails.cached !== null) put(join(dir, 'home/.local/tmux-3.6/bin/tmux'), fails.cached ?? RUNS);
  const fetched = join(dir, 'fetched');
  put(join(dir, 'bin/curl'), `#!/bin/sh\ntouch '${fetched}'\ncat '${release(dir, fails.built ?? RUNS)}'\n`);
  const installed = join(dir, 'installed');
  writeFileSync(installed, '');
  const r = spawnSync(join(ROOT, '.github/setup-runner.sh'), [], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env, PATH: `${join(dir, 'bin')}:${process.env['PATH']}`, HOME: join(dir, 'home'), LC_ALL: 'C.UTF-8',
      GITHUB_PATH: '', CALLBOARD_BWRAP: '', FAKE_REFUSED: fails.source ?? '', FAKE_MISSING: fails.pkg ?? '', FAKE_INSTALLED: installed,
    },
  });
  return { status: r.status, stderr: r.stderr, output: `${r.stdout}${r.stderr}`, built: existsSync(fetched), packages: readFileSync(installed, 'utf8').split('\n').filter(Boolean) };
}

test('a third-party apt source that refuses the update does not fail the setup', (t) => {
  const r = runSetup(t, { source: 'microsoft' });
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /lanes: bubblewrap makes a namespace/);
});

test('Ubuntu\'s own archive refusing the update fails the setup, which says so', (t) => {
  const r = runSetup(t, { source: 'ubuntu' });
  assert.notEqual(r.status, 0, r.output);
  assert.match(r.stderr, /^setup-runner: apt could not update from Ubuntu's archive/m);
});

test('a package that cannot be installed fails the setup, which says the suite needs it', (t) => {
  const r = runSetup(t, { pkg: 'xdg-dbus-proxy' });
  assert.notEqual(r.status, 0, r.output);
  assert.match(r.stderr, /Unable to locate package xdg-dbus-proxy/);
  assert.match(r.stderr, /^setup-runner: apt could not install the packages the suite needs from Ubuntu's archive/m);
});

const BUILD_ONLY = ['build-essential', 'bison', 'pkg-config', 'libevent-dev', 'libncurses-dev', 'curl', 'ca-certificates'];

test('with a restored tmux that runs, the setup builds none and installs no package only a build needs', (t) => {
  const r = runSetup(t);
  assert.equal(r.status, 0, r.output);
  assert.equal(r.built, false, r.output);
  assert.match(r.output, /^tmux 3\.6$/m);
  assert.deepEqual(r.packages.filter((p) => BUILD_ONLY.includes(p)), []);
  for (const p of ['bubblewrap', 'xdg-dbus-proxy', 'make', 'libevent-core-2.1-7t64', 'libtinfo6']) assert.ok(r.packages.includes(p), `${p} in ${r.packages.join(' ')}`);
});

test('with no tmux restored, or one that does not run or is another version, the setup builds it', (t) => {
  for (const cached of [null, '#!/bin/sh\nexit 127\n', '#!/bin/sh\necho tmux 3.6\nexit 1\n', '#!/bin/sh\necho tmux 3.4\n']) {
    const r = runSetup(t, { cached });
    assert.equal(r.status, 0, r.output);
    assert.equal(r.built, true, r.output);
    assert.match(r.output, /^tmux 3\.6$/m);
    assert.deepEqual(BUILD_ONLY.filter((p) => !r.packages.includes(p)), []);
  }
});

test('a tmux that does not run once built fails the setup', (t) => {
  const r = runSetup(t, { cached: null, built: '#!/bin/sh\necho "tmux: error while loading shared libraries" >&2\nexit 127\n' });
  assert.notEqual(r.status, 0, r.output);
  assert.match(r.stderr, /error while loading shared libraries/);
});

test('--cache names where tmux goes, and a key of its version, the system, and the script\'s own text', (t) => {
  const at = join(tempDir(t), 'setup-runner.sh');
  const text = readFileSync(join(ROOT, '.github/setup-runner.sh'), 'utf8');
  const ask = (script: string) => {
    writeFileSync(at, script, { mode: 0o755 });
    const r = spawnSync(at, ['--cache'], { encoding: 'utf8', env: { ...process.env, HOME: '/home/someone', LC_ALL: 'C' } });
    const m = /^path=(.+)\nkey=(.+)\n$/.exec(r.stdout);
    assert.ok(r.status === 0 && m, `${r.stdout}${r.stderr}`);
    return { path: m[1]!, key: m[2]! };
  };
  const now = ask(text);
  assert.equal(now.path, '/home/someone/.local/tmux-3.6');
  assert.match(now.key, /^tmux-3\.6-[a-z]+[\d.]*-\w+-[0-9a-f]{64}$/);
  assert.deepEqual(ask(text), now, 'the same script, the same key');
  assert.notEqual(ask(`${text}# changed\n`).key, now.key);
});
