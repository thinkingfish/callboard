---
status: no-go
opened: 2026-11-28
updated: 2026-11-29
prs: [1]
---

# Paseo as Callboard's runtime adapter

## Goal

Decide whether Paseo should launch Callboard's agent sessions and deliver
prompts to them, in place of tmux. Paseo runs Claude Code and Codex under
its own daemon. The kickoff letter (`docs/kickoff-m1.md`) asked for the
evaluation and said it must not block the M1 demo.

## Decision Criteria

The kickoff letter set these before the work. With both harnesses, an
adapter must provide:

1. a session identity that survives a restart of the adapter and of
   Callboard;
2. launch under a named profile, with the account confirmed by the harness
   itself, not only by the environment passed in;
3. a delivery result good enough to avoid sending a prompt twice after
   reconnecting;
4. a way to tell whether a session is idle, working, or waiting on a
   permission prompt.

If Paseo missed any of these for either harness, M1 was to be built on
tmux. Because Paseo runs agents outside tmux, the letter also asked how
the developer would open a session and answer in it. The letter required
asking the developer before importing Paseo's SDK or copying its code,
because it understood Paseo to be AGPL-3.0.

## Scope

Paseo 0.18.1 (`@getpaseo/cli`, `server`, `client`, `protocol`, `relay`, and
`plugin`), installed into a scratch directory with the daemon's home also
in scratch. Claude Code 2.1.332 and Codex 0.164.0, under the company
profiles `~/.claude` and `~/.codex` only. Evaluated on 2026-11-28.

## Evidence

Source: `docs/adapter-evaluation.md` (4609be9). A subagent ran the
evaluation and reported these results; the author did not repeat them.
Every result below is observed by that subagent, not re-measured.

| Requirement | Claude Code | Codex |
| --- | --- | --- |
| Session identity survives restarts | Pass | Pass |
| Launch under a named profile, confirmed by the harness | Pass (a missing profile fails at the first turn, not at launch) | Pass |
| Delivery result that prevents double sends | Pass through the SDK; partial through the CLI | Pass through the SDK; partial through the CLI |
| Idle, working, or waiting on a permission | Pass | Pass |

- **Delivery.** The SDK's `send(text, { messageId })` keeps receipts on
  disk. Re-sending the same ID was a no-op before and after a daemon
  restart. `paseo send` on the CLI generates a fresh ID each time, so a
  CLI retry delivers twice.
- **Daemon restart.** A restart kills every harness process. In-flight
  turns and pending permissions are lost. With tmux, harnesses keep
  running when Callboard restarts.
- **Attach.** There is no attach to the native TUI. A person answers with
  `paseo send` and `paseo permit`, or through Paseo's web or desktop UI.
  `paseo attach` only streams output.
- **Other gaps.** A message from a person interrupts a busy agent by
  default. On first start the daemon downloads a speech model of about
  631 MB (observed size, as reported).
- **License.** Version 0.18.1 declares Apache-2.0 in every package and in
  its LICENSE file. The LICENSE history shows MIT on 2026-02-05, AGPLv3
  from 2026-02-25, and Apache-2.0 since 2026-08-27 (Paseo commit "Update
  project licensing (#3944)").

## Design and Implementation

No Paseo code was imported or copied. M1 was built on tmux. Workflow state
in SQLite refers to sessions only by adapter ref and tag
(`src/adapters/types.ts`), so a later switch stays inside
`src/adapters/`. The tmux results that shaped the implementation (trust
dialogs, Claude's default profile, Codex's title thread, unsent input) are
in `docs/adapter-evaluation.md` and the
[M1 core entry](2026-11-28-m1-core.md).

## Outcome

No-go for M1. Paseo meets the four requirements for both harnesses, but
only through its SDK. Three mechanisms decided it:

1. **Idempotent send only through the SDK.** The CLI cannot avoid a double
   send after a reconnect. Using the SDK means importing it, which the
   letter required the developer to approve; `AGENTS.md` also requires
   asking before adding a runtime dependency.
2. **In-flight turns lost on a daemon restart.** Every harness process
   dies with the daemon, so a restart loses work that a tmux session would
   keep.
3. **No native terminal attach.** The developer could not open a session
   and answer it in the harness's own TUI, which is how they work today.

**The license is no longer a blocker.** The letter's ask-first rule rested
on AGPL-3.0. Paseo has been Apache-2.0 since 2026-08-27, and the developer
said on 2026-11-29 that Apache-2.0 is acceptable. A Paseo SDK import still
needs the developer's approval as a runtime dependency under `AGENTS.md`.

## Derived Documents

- `docs/adapter-evaluation.md`: the full evaluation, including tmux.

## Deferred or Reopen Items

- **Reopen when** a Paseo release, or another daemon-based adapter, keeps
  harness processes and their in-flight turns across a daemon restart,
  and lets the developer attach to the harness's native TUI, and offers
  idempotent delivery either through an interface that needs no new
  runtime dependency or through an SDK the developer approves as one.
  A change in how the developer wants to answer sessions (for example,
  accepting Paseo's web or desktop UI instead of the native TUI) would
  remove the third condition. Retest from a release after 2026-08-27.
- **Side effects of the evaluation**, under the developer's company
  profiles, as listed in `docs/adapter-evaluation.md` and not rechecked
  here: Codex added a trust entry for the scratch repository to
  `~/.codex/config.toml`, and archiving the test agents moved two rollouts
  into `~/.codex/archived_sessions/`.

## Appendix: Skills Invoked

- The record is incomplete: this entry was written on 2026-11-29 from
  `docs/adapter-evaluation.md` and Git history, and neither names a skill
  invoked during the evaluation.
