#!/bin/sh
# Prepares a GitHub-hosted Ubuntu runner for `npm run check`
# (.github/workflows/check.yml). The suite never starts Claude or Codex; it
# needs tmux, bubblewrap for the lane tests, xdg-dbus-proxy for an agy
# advisor's lane (test/e2e-agy.test.ts, which skips without it), make for
# the check-command tests, and git, which the runner has.
#
# - A UTF-8 locale, which the workflow sets (LANG): without one, tmux writes
#   a tab in a format's output as "_", and Callboard's tmux adapter, which
#   separates a format's fields with tabs, cannot read its sessions.
# - tmux 3.6, built from its release, the tmux Callboard runs on. Ubuntu
#   24.04 packages 3.4, on which close, on a busy machine, finds a session's
#   pane dead with no exit status recorded within its wait, and two close
#   tests fail. The workflow caches the build: `setup-runner.sh --cache`
#   prints where it goes and its cache key, and does nothing else. A tmux
#   restored from there that runs is kept, and the packages only a build
#   needs are left out; otherwise it is built here.
# - bubblewrap: Ubuntu 24.04 lets an unprivileged process make a user
#   namespace only under an AppArmor profile that allows it; the runner is a
#   VM of its own, so the restriction is lifted for the run. The lane tests
#   skip themselves where bwrap cannot run; the step runs their own probe
#   (bwrapStatus in src/lanes.ts) and fails with its reason rather than let
#   them skip. It runs after actions/setup-node, from the checkout.
# - apt reads Ubuntu's own sources only, which have every package installed
#   here. The runner image adds third-party ones (packages.microsoft.com),
#   and one that refuses an update fails all of `apt-get update`.
set -eu
TMUX_VERSION=3.6
UBUNTU_SOURCES=/etc/apt/sources.list.d/ubuntu.sources
prefix="$HOME/.local/tmux-$TMUX_VERSION"

if [ "${1:-}" = --cache ]; then
  system=$(. /etc/os-release && echo "$ID$VERSION_ID")
  text=$(sha256sum < "$0")
  echo "path=$prefix"
  echo "key=tmux-$TMUX_VERSION-$system-$(uname -m)-${text%% *}"
  exit 0
fi

case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
  *UTF-8* | *utf8*) ;;
  *) echo "setup-runner: the locale is not UTF-8 (LANG=${LANG:-}); tmux would write format tabs as _" >&2; exit 1 ;;
esac

apt_ubuntu() {
  sudo DEBIAN_FRONTEND=noninteractive apt-get -o Dir::Etc::sourcelist="$UBUNTU_SOURCES" -o Dir::Etc::sourceparts=/dev/null "$@"
}
apt_ubuntu update -q || { echo "setup-runner: apt could not update from Ubuntu's archive ($UBUNTU_SOURCES); its error is above" >&2; exit 1; }
install() {
  apt_ubuntu install -yq --no-install-recommends "$@" \
    || { echo "setup-runner: apt could not install the packages the suite needs from Ubuntu's archive ($UBUNTU_SOURCES); its error is above" >&2; exit 1; }
}
# The last two are the libraries tmux runs on.
install bubblewrap xdg-dbus-proxy make libevent-core-2.1-7t64 libtinfo6

if ! found=$("$prefix/bin/tmux" -V 2>/dev/null) || [ "$found" != "tmux $TMUX_VERSION" ]; then
  echo "setup-runner: no cached tmux $TMUX_VERSION that runs; building it"
  install build-essential bison pkg-config libevent-dev libncurses-dev curl ca-certificates
  src=$(mktemp -d)
  curl -fsSL "https://github.com/tmux/tmux/releases/download/$TMUX_VERSION/tmux-$TMUX_VERSION.tar.gz" | tar -xz -C "$src" --strip-components=1
  (cd "$src" && ./configure --prefix="$prefix" >/dev/null && make -j"$(nproc)" >/dev/null && make install >/dev/null)
  rm -rf "$src"
fi
if [ -n "${GITHUB_PATH:-}" ]; then echo "$prefix/bin" >> "$GITHUB_PATH"; fi

restrict=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
if [ -e "$restrict" ] && [ "$(cat "$restrict")" != 0 ]; then
  sudo sysctl -q -w kernel.apparmor_restrict_unprivileged_userns=0
fi

"$prefix/bin/tmux" -V
bwrap --version
command -v xdg-dbus-proxy >/dev/null || { echo 'setup-runner: xdg-dbus-proxy is not on PATH; the agy lane tests would skip' >&2; exit 1; }
NODE_NO_WARNINGS=1 node --input-type=module -e "
  const { bwrapStatus } = await import('./src/lanes.ts');
  const r = bwrapStatus();
  if ('problem' in r) { console.error('setup-runner: the lane tests would skip: ' + r.problem); process.exit(1); }
  console.log('lanes: bubblewrap makes a namespace at ' + r.path);
"
