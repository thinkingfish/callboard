// CI's runner setup (.github/setup-runner.sh) against stand-ins for sudo,
// apt-get, tmux, and the lane tools: which apt sources it depends on, and
// what it says when a package the suite needs cannot be had. The stand-in
// apt-get reads the sources the real one would: every file under /etc/apt,
// the runner image's third-party ones included, unless its options name
// Ubuntu's alone.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { tempDir } from './helpers.ts';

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
  if [ "$p" = "$FAKE_MISSING" ]; then echo "E: Unable to locate package $p" >&2; exit 100; fi
done
`;

/** Runs the setup with one source refusing the update, or one package that no source has. */
function runSetup(t: TestContext, fails: { source?: 'ubuntu' | 'microsoft'; pkg?: string }) {
  const dir = tempDir(t);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: 0o755 });
  };
  put(join(dir, 'bin/apt-get'), APT_GET);
  put(join(dir, 'bin/sudo'), '#!/bin/sh\nexec env "$@"\n');
  for (const tool of ['sysctl', 'bwrap', 'xdg-dbus-proxy']) put(join(dir, 'bin', tool), '#!/bin/sh\nexit 0\n');
  // Already built, so the setup does not download it.
  put(join(dir, 'home/.local/tmux-3.6/bin/tmux'), '#!/bin/sh\necho tmux 3.6\n');
  const r = spawnSync(join(ROOT, '.github/setup-runner.sh'), [], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env, PATH: `${join(dir, 'bin')}:${process.env['PATH']}`, HOME: join(dir, 'home'), LC_ALL: 'C.UTF-8',
      GITHUB_PATH: '', CALLBOARD_BWRAP: '', FAKE_REFUSED: fails.source ?? '', FAKE_MISSING: fails.pkg ?? '',
    },
  });
  return { status: r.status, stderr: r.stderr, output: `${r.stdout}${r.stderr}` };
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
