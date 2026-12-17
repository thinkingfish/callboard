---
status: shipped
opened: 2026-12-16
updated: 2026-12-16
prs: [141]
beta_skills: [pr-guide]
---

# Let CI's runner setup tolerate a failing third-party apt source

`.github/setup-runner.sh` now has apt read Ubuntu's own sources only, so a
third-party source that comes with GitHub's runner image can no longer fail
a CI job before its tests start. Callboard task `callboard.163`, derived
from `callboard.153`. Single-PR lifecycle on the branch
`tolerate-apt-source`.

## Goal

On PR #137, the first attempt of CI run 49683780661 failed its job "unit
and CLI" before any test ran: `sudo apt-get update -q` exited 100 because
`https://packages.microsoft.com/ubuntu/24.04/prod` answered 403 for its
`InRelease` ("The repository ... is no longer signed"), and the script has
`set -eu`. The developer decided to tolerate it (Q239 on `callboard.153`).
A second attempt of that run passed both jobs.

A third-party source that fails must not fail the setup. A package the
suite needs that cannot be installed must still fail it, with a clear
reason.

## Scope

In: the script's two apt steps and a test of them. Out: retrying a failed
download, and the script's other download (tmux's release from GitHub).

## Evidence

- **Every package comes from Ubuntu's archive (measured).** In the log of
  CI run 49690896427 (2026-12-16, main), `bubblewrap`, `xdg-dbus-proxy`,
  `build-essential`, `libevent-dev`, and `ca-certificates` download from
  `azure.archive.ubuntu.com`, and `make`, `bison`, `pkg-config`,
  `libncurses-dev`, and `curl` are already at Ubuntu's versions.
- **Ubuntu's sources are a file of their own.** The runner image's
  `configure-apt-sources.sh` (actions/runner-images) edits
  `/etc/apt/sources.list.d/ubuntu.sources` on every image after 22.04, and
  `install-ms-repos.sh` installs Microsoft's package, which adds its own.
- **Real apt, in an `ubuntu:24.04` container** with a local third-party
  source that answers 403 (measured):

  | apt reads | which source fails | `apt-get update` exits |
  | --- | --- | --- |
  | every source | third-party, 403 | 100 |
  | `ubuntu.sources` only | third-party, 403 | 0 |
  | `ubuntu.sources` only | Ubuntu's, 403 | 100 |
  | `ubuntu.sources` only | Ubuntu's, no connection | 0, with warnings |

- **The script's own apt steps in that container (measured)**, with a
  stand-in for `sudo` and everything after the install cut off. Before the
  change: exit 100, with apt's `403  Forbidden`. After it: exit 0, with
  the packages installed. With Ubuntu's archive answering 403 instead, the
  new script stops with `setup-runner: apt could not update from Ubuntu's
  archive (/etc/apt/sources.list.d/ubuntu.sources); its error is above`.

## Design and Implementation

- **Ubuntu's sources only, for the update and the install.** Both go
  through `apt_ubuntu`, which sets apt's `Dir::Etc::sourcelist` to
  `ubuntu.sources` and `Dir::Etc::sourceparts` to `/dev/null`.
- **Rejected: warn when the update fails, and let the install decide.** A
  403 from Ubuntu's own archive would pass the update step too, and the
  install would then run on the image's old package lists.
- **A reason for each failure.** When either step fails, the script prints
  a `setup-runner:` line after apt's own error, saying which step failed
  and which sources file it read.
- **Unchanged:** when apt cannot connect to Ubuntu's archive at all, its
  update still exits 0 with warnings, as before, and the install step is
  the one that fails if it cannot get a package.

`test/setup-runner.test.ts` runs the whole script against stand-ins for
`sudo`, `apt-get`, tmux, and the lane tools. Its `apt-get` counts the
third-party source in unless the options leave it out. All three tests
failed before the change: the first with the CI failure's own exit code,
100, the other two on the missing `setup-runner:` line.

## Outcome

Shipped in PR #141 from the branch `tolerate-apt-source`, in commit
8a28c0c. The review converged on that commit in round 1, with no findings.
`callboard check --task callboard.163` passed there on a clean tree (6m
19s, measured).

**On GitHub's runner (measured).** CI run 49989974703, on 8a28c0c merged
with main at f57c328, is the first with the new script, and both jobs
passed: "unit and CLI" with 1093 tests and "end-to-end" with 163, none
skipped. In each job's log, the update read Ubuntu's archive alone, with
no request to `packages.microsoft.com`, the install added its packages, and
the lane probe passed. Microsoft's source was not seen failing during that
run, so a refusal there is covered by the test and the container, not by a
hosted run.

## Deferred or Reopen Items

None.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — its rule to report validation at its actual strength
  put "Not yet run on a GitHub runner" first in PR #141's validation
  section, with where the `ubuntu.sources` path came from. That was the
  one open gap, and the PR's own CI run then closed it.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — the test before the fix.
- `engineering-journal` — this entry.
- `pr-guide` (beta) — PR #141's body.
