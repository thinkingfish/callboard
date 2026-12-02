---
status: shipped
opened: 2026-11-30
updated: 2026-12-02
prs: [60]
---

# Namespaced lanes: each client's sessions run in a bubblewrap namespace

## Goal

Make client separation hold for agents, not only for well-behaved ones.
Agent lanes (`2026-11-29-agent-lanes.md`) check Callboard's own commands,
keyed on environment variables a session can unset; every session runs as
the same Unix user and can open the database, other clients' worktrees,
and profiles directly ("The limit" in `docs/design-m1.md`). This is
Callboard task `callboard.48`, from idea I4. The developer decided on
2026-11-30: "as for I4, we can use bubblewrap". The design was the
proposal in `docs/design-m1.md`; this effort built it and turned the
proposal into a description of what was built ("Namespaced lanes").

## Decision Criteria

From the task brief, written before the work:

- With `lanes.enabled` on for a test client, its sessions run in a
  bubblewrap lane that cannot read the database, other clients'
  repositories, worktrees, profiles, credentials, or the tmux socket.
- The exchange works end to end with the fake harness in a lane.
- With it off, nothing changes for the client.
- `npm run check` passes, with an e2e test that runs wherever bwrap works
  and skips with a clear reason where it does not.

## Scope

Settled by the brief: bubblewrap, one lane per client, deny by default;
the harnesses' own sandboxes off inside a lane with their approval
prompts kept (the proposal's option 1); `lanes.enabled` per client, off
by default; no read socket (reads inside a lane say Callboard's views are
not available; signals work through the client's spool); no credentials
bound by default. Out of scope: the AppArmor and one-user-per-client
options, the read socket, the console's lane display, and turning lanes
on for any real client, which is the developer's.

## Evidence

- **bwrap works here, nested bwrap does not.** Measured on 2026-11-30 on
  the developer's machine (kernel 7.0.0-44, bwrap 0.11.1):
  `callboard lanes run probe -- bwrap --ro-bind / / --dev /dev true`
  prints "bwrap: No permissions to create a new namespace, likely because
  the kernel does not allow non-privileged user namespaces" and exits 1,
  as the proposal measured on 2026-11-29. So the harness sandboxes, which
  are bubblewrap on Linux, cannot run inside a lane as configured.
- **DNS needs `/run/systemd/resolve`.** In a first probe lane with only
  `/usr` and `/etc`, `getent hosts github.com` failed:
  `/etc/resolv.conf` is a symlink to
  `../run/systemd/resolve/stub-resolv.conf`. The lane binds that
  directory read-only; `getent hosts api.anthropic.com` then resolves.
- **`--clearenv` leaked the launching environment.** The first run of the
  nothing-leaks test found a marker variable from the launching shell in
  `/proc/[0-9]*/environ` inside the lane. bwrap's `--clearenv` changes
  bwrap's environment after it started; the starting environment stays
  in `/proc/<pid>/environ`, and with `--unshare-pid` the lane's process 1
  is a fork of bwrap. In a real launch that is the tmux pane's
  environment, inherited from whichever shell started the tmux server.
  Fixed by starting bwrap through `env -i` (keeping only `TERM`); the
  test passes since.
- **Real harnesses, checked by hand on 2026-11-30** with a throwaway
  Callboard home and a client bound to the default profiles (`~/.claude`,
  `~/.codex`), through `callboard lanes run`: `claude --version` printed
  `2.1.333 (Claude Code)` and `codex --version` printed
  `codex-cli 0.172.0` (their install directories bound as tools);
  `claude -p` with `{"sandbox":{"enabled":false}}` answered a prompt and
  ran one Bash tool call (`ls -a ~`, which listed only the bound paths:
  `.cargo .claude .claude.json .codex .config .gitconfig .local
  workspace`); `codex exec -s danger-full-access` answered "OK" (3,291
  tokens). Both logins worked from the bound profiles. Not checked by
  hand: an interactive Callboard launch of either harness in a lane (the
  trust dialog, the hooks reaching the spool, startup confirmation from
  the transcript or rollout), MCP servers such as skills-mcp, and whether
  Claude Code's writes to `~/.claude.json`, a single-file bind, all
  succeed (a write that renames a new file over it would fail with
  `EBUSY`). These need the first real client turned on, with the
  developer watching.

- **Review round 1 broke the boundary through `.git`** (2026-12-01).
  With the client's repositories read-write, a probe from the reviewer
  wrote `.git/hooks/post-checkout` from inside the lane; Callboard's own
  `git worktree add` at the next `start` ran it outside the lane, and it
  read a file in Callboard's home. A second probe set `lanes.shared` to a
  link to Callboard's home, which the refusal judged by its name and
  bwrap followed. Both are regressions in `test/e2e-namespace.test.ts`
  now. Checked while fixing it: git honours a `commondir` file even in a
  main repository's `.git` (`core.fsmonitor` in the config it points to
  ran on `git status`), so making only `config` and `hooks` read-only
  would not have closed it; and bwrap cannot bind onto a path that is a
  symlink ("Unable to mount source on destination"), so a linked shared
  path is bound where it leads, with the same link added under the
  lane's home.

## Design and Implementation

`docs/design-m1.md`, "Namespaced lanes (callboard.48)", is the full
description. In short:

- `src/core/lanes.ts` (pure): the bind list's mount order (parents first;
  a path named twice bound once, read-write if either asks; a read-only
  bind inside a read-write one dropped), the bwrap argv, the client's
  directory name, the `lanes.*` value checks, and the refusal rule for
  shared and client paths.
- `src/lanes.ts`: `laneFor` gathers a client's binds from the database
  (its active initiatives' repos, its open tasks' repos, worktrees, and
  tracked repos, its profiles) and the filesystem (system directories,
  tools and where the harnesses really live, the Callboard files a hook
  needs), plus `lanes.shared`, `lanes.paths`, the spool, status, and cache
  directories, and the launch's briefing file. `bwrapStatus` finds and
  probes bwrap once per process. `inLane` wraps a launch command;
  `lanesShowText` and `laneStatusLine` are the views.
- `src/launch.ts`: a client with its lane on launches through `inLane`, or
  is blocked when bwrap cannot run; a briefing that no longer fits inline
  once the lane's binds lengthen the command goes in a file; the launch
  records no `temp_dir`; `plan` prints the bwrap command and what the
  lane cannot do.
- `src/adapters/harness.ts`: in a lane, Codex gets
  `-s danger-full-access` with the plan's approval policy, and Claude
  Code `{"sandbox":{"enabled":false}}` in its flag settings.
- `src/spool.ts` and `src/engine.ts`: `readSpool` reads each lane's
  directory under the spool; `ownClientOnly` rejects a signal from a
  lane's directory that names another client's task, participant, or
  launch, or that sits in a directory of no client.
- `src/agents.ts`: `readStatus` also reads each lane's status directory.
- `src/cli.ts`: `laneGate` lets a process with `CALLBOARD_LANE` run only
  signals, `help`, and `journal`; `lanes show` and `lanes run` are the
  developer's. `src/prefs.ts` refuses shared and client paths a lane must
  not see; `src/core/prefs.ts` holds the four keys.
- `src/core/prompts.ts`: a briefing in a lane ends with "Your lane".
- `src/view.ts`: one `Lane` line per client in `status`.

After review round 1:

- A repository is read-only in its client's lane, `.git` included; git's
  `objects`, `refs`, `logs`, `reftable`, `rr-cache`, `lfs`, and
  `review-feedback` (its `bin/` read-only) are read-write, as are the
  client's worktrees and their git directories, while each worktree's
  `.git` file, `commondir`, and `config.worktree` stay read-only.
  `normalizeBinds` no longer drops a read-only bind inside a read-write
  one. The Callboard checkout's `src/` is then read-only in the client
  that develops it, which the reviewer named as a residue.
- `lanes.shared` and `lanes.paths` are judged and bound where they
  really are (`realPath`).
- A derive from a lane's spool directory into a repository not already
  the client's waits for the developer, naming the other client when
  there is one (`proposeDerivation`'s `from.lane`).
- `lanes show` and `plan` warn when a profile is a harness default, which
  the developer's own sessions use outside lanes, or another client's
  whose lane is off.
- `readStatus` reads only the launch's own client's status directory.

Merged with main at abc9272 (2026-12-01): the advisor, which main added,
launches through the same path as every session, so a client's advisor
runs in its lane, with its directory or checkout bound like a worktree
and its case read-write (`LaneExtra.worktrees` and `writable`); a test
in `test/e2e-namespace.test.ts` has it brief from inside the lane. Its
read commands (`advisor status`, `memory`) say the views are not
available there, as for any session in a lane.

Merged with main again at 0bdf4ce (#55, the advisor console and pool):
the pool's sessions are advisor participants that each start through
`launchParticipant`, so each runs in its client's lane with its checkout
or home and its case bound as before; `advisor.max-sessions` sits beside
the `lanes.*` preferences. Review round 9 found what the merge left out:
main's consult and check prompts tell the advisor to run
`callboard advisor item`, which the lane refuses, so a laned advisor
would have checked a PR body it never saw; and a memory change refused
at ingest became a rejected signal for the developer while the session
believed it saved. For a laned client the item now goes in
`item-C<n>.md` or `item-K<n>.md` in the session's case, named by the
prompt, and a refused memory change is typed back into the session as a
handoff carrying what the note now reads ("Reads without the database"
in the design note). Round 11 found the refusal could reach the wrong
session: it went to the slot, and the slot could be given a fresh session
for other work first. It then named the launch that made the change, kept
that slot busy until read, and was cancelled if that session had ended.
The merge of #59 (memory-maker) removed all of it: advisors now propose,
and only the memory-maker writes, so no advisor's change is refused.

Scratch on disk (2026-12-01, added to the brief by the developer through
the lead after review converged): "for `/tmp`, I'm more worried about
running out of ram. Any reason we cannot just namespace under the actual
`/tmp` and mount a subdirectory per-lane?" A lane's `/tmp` and `$HOME`
had been tmpfs mounts with no size, so each could take half of RAM, and
Callboard could not attribute that memory: tmpfs pages are not in a
session's resident memory, and the gate reads only the watcher's own
mounts. Each laned session now gets
`<root>/lanes/<client>/<tmux session>/{tmp,home}`, bound at `/tmp` and
`$HOME`. The root is `/var/tmp/callboard-<uid>`, or the global
`lanes.scratch`; it is not under `/tmp`, which is a tmpfs on some
distributions. Every level is 0700, and each must be a directory the
developer owns, not a link, because `/var/tmp` is writable by every user.
The launch records the directory as its `temp_dir` and makes it just
before tmux starts the session. Each pass removes this home's scratch
whose session is no longer alive, and the sweep does the same under
roots recorded earlier. `lanes run` gets its own, named for its process.
The root is not bound into any lane, and `pref set lanes.scratch`
refuses one inside a path lanes see. The developer's question also
suggested a subdirectory of the actual `/tmp`. That was not used: on a
system whose `/tmp` is a tmpfs it would still use RAM.

Review round 6 (on deede0d) found that the pane's command grew by about
700 bytes for each of the client's worktrees, since 349bd4b gave each
four binds. tmux takes at most 16364 bytes, so a client with about 16
worktrees (8 open pair tasks) could launch nothing, the advisor included.
The reviewer hit this with a long `CALLBOARD_TEST_TMP`; the e2e tests
passed with the default one. Of the reviewer's two fixes, bwrap now reads
its options from `bwrap.args` in the session's scratch (`--args 3`),
rather than binding only the launching session's own worktree. That keeps
what a lane sees unchanged, and it keeps `lanes.env` values off the
command line. bwrap 0.11.1 takes options from the file but not the
command, so the harness's argv stays on the command line, as it is
outside a lane.

Choices the brief left open:

- **`callboard lanes run`** was added beyond the brief's list. The
  nothing-leaks test needs to run a script in exactly the lane a session
  gets, and the developer needs the same to check a client by hand before
  turning its lane on. It is a developer action.
- **The status line's figures** (`callboard statusline`) would have had
  nowhere to go: `$CALLBOARD_HOME/status` is absent in a lane. Each lane
  binds its own directory there, as for the spool.
- **The briefing says what the lane allows.** Without it, an agent's
  first sign would be a failed push or a refused `status`.
- **Only the Callboard files a lane needs are bound**, not the checkout:
  the checkout's `.callboard-worktrees/` holds other tasks' worktrees.
- **Warnings, not refusals,** for a repository or profile two clients
  share: Callboard allows both today, and the developer decides.

## Outcome

Shipped on branch `each-client-s` (PR 60), which merges this entry. The
review exchange first converged at round 3 (claude-reviewer, `verdict:
converged`) on 349bd4b, after round 1's five findings were fixed there
(see Evidence and "After review round 1"). Scratch on disk, the bwrap
option file, and two merges with main reopened it; it converged again at
round 13 on 0ceeadb. A third merge with main (5a2db6f, #57 and #58) made
a briefing's sections depend on the task's kind, which `briefing submit`
read from the database; in a lane it then skipped the headings check
(review round 15). The briefing prompt now passes `--kind`, and
without it the command refuses a briefing complete for neither kind.
A fourth merge (e442caa, #59) brought the memory-maker and standby
advisors. Both start through `launchParticipant`, so both run in the
client's lane; the laned advisor test now has the advisor propose from
the lane and the memory-maker write it there. Review round 17 found
that a standby session's lane, fixed when it starts, does not hold the
checkout `takeStandby` makes later (not at all for a repository added
since, read-only otherwise). A client in its lane now keeps no standby,
so each briefing or question starts a fresh session whose lane binds
its checkout. Moving the advisor's checkout under its home, which every
standby lane binds, would keep standby for laned clients; it moves
#58/#59's checkout path, and is left for when the start time matters.

Against the decision criteria:

- With `lanes.enabled` on for a test client, its lane read none of the
  database, another client's repository, worktree, or profile, `~/.ssh`,
  `~/.config/gh`, another process's environment, or the tmux socket
  (`test/e2e-namespace.test.ts`, "nothing leaks"), and since 349bd4b
  could not plant a hook, config, or git pointer that runs outside it.
  Met.
- The exchange ran to convergence with the fake harness, author and
  reviewer both in the lane. Met.
- With it off, nothing changes: a client whose lane is off starts as
  before, bwrap or not (the no-bubblewrap test), and the rest of
  `npm test` passes. Met.
- `npm run check` passed at 349bd4b (exit 0, no test failed or
  skipped), with the nine tests of `test/e2e-namespace.test.ts` running,
  not skipped, on the developer's machine; they skip, saying why, where
  bwrap cannot make a namespace. Met.

After scratch moved to disk, `npm run check` passed again (exit 0; 381,
139, and 1 tests in its three groups, none failed or skipped), with the
13 tests of `test/e2e-namespace.test.ts` running. A first run had one
failure: `test/migration.test.ts` read 17 untracked schema fixtures that
`generate.ts origin/main` had written into this worktree, from main's
newer schema. I did not run it. With them moved out, the file passed.
The test of scratch removal first failed because `tmux display-message
-p` prints nothing for a session that does not exist, so the adapter's
`inspect` returned an empty record with `alive` true. The removal now
also requires a non-empty session tag (`sessionAlive` in `src/gate.ts`).

Lanes are on for no real client; turning one on is the developer's step,
with the hand checks listed under Evidence as not yet done.

## Deferred or Reopen Items

- **The read socket**, when agents need `status` from a lane (design doc,
  "Reads without the database").
- **The console's client header** showing the lane, as the proposal
  described for `status`.
- **The first real client in a lane**, with the developer watching: the
  hand checks listed under Evidence as not yet done.
- **Pushing from a lane** needs a per-client credential in `lanes.paths`;
  until then the developer pushes from their shell.
- **Submodules and nested repositories.** A worktree's submodule git
  directories lie under its read-write git directory, and a session can
  make a `sub/.git` of its own in its worktree; git run there, outside
  the lane, uses the lane's config. Reopen when a laned client's
  repository has submodules, or when Callboard runs git below a
  worktree's top.
- **The harness sandboxes inside a lane** (the proposal's options 2 and
  3), should the lane alone prove too coarse.

## Appendix: Skills Invoked

- `engineering-journal` — this entry, opened and closed.
- `review-exchange` — answering review round 1.
