---
status: open
opened: 2027-01-01
updated: 2027-01-01
---

# Small faults in sessions and tasks

Callboard task `callboard.289`, from ideas I562, I464, I385, I290, and I301. Single-PR
lifecycle for the branch `small-sessions`, which merges this entry.

## Goal

Five small faults go, each in a commit of its own. I562, I464, and I385 were found by
reading the code. Each was reproduced on main (`62283555`) by a failing test before its
fix, and all five were there.

## Changes

- **I562.** `callboard derive` refuses a branch whose worktree directories another task
  has, in the words `task add` uses (`sharesDirectories` in `src/tasks.ts`). It looks
  again when the developer approves a held handoff, before the scope is widened, and in
  the transaction that adds the task.
- **I464.** A start without `--force` joins the line when it would leave an older launch
  of its workspace, which could start now, no place under that one's own session limit
  (`placesTaken` in `src/gate.ts`). When the older ones lose nothing, it starts.
- **I385.** A launch keeps where its session was found (`launches.place`, the socket path
  of its tmux server). Before the adapter says a session has gone, it asks the server
  there. If the session runs there, tmux counts as out of reach: the pass ends nothing,
  and `[tmux]` names the server and the `TMUX_TMPDIR` to start the watcher with.
- **I290.** `[writer-waiting]` and `[stopped]` name the command that Codex's approval
  review rejected in the turn the session ended, with the reason (`src/denials.ts`).
- **I301.** `callboard delegate handoff --answers` lists every answer to a delegate's
  questions and records nothing, and the handoff names it. Attention and the console
  suggest `answered Q<id> --note "<what you replied>"` for a delegate's question, and for
  one from a session Callboard did not launch.

## Decisions

- **I464 counts places, not waits.** An older launch that could not start now keeps no
  place: one of a parked task, one in its pause after a failed start, or one that its own
  initiative's lower limit holds. Holding a start for these would leave a place empty.
  Another workspace's line is apart, as it was. The first version compared the older
  launches with the new start's own limit, so a start from an initiative with a higher
  limit, or none, could still take the last place (round 1 of the review).
- **I385 refuses rather than reaches over.** The adapter could have gone on with
  `tmux -S <path>` for the sessions it found there. New sessions would then start on a
  second server, and every command shown to the developer would need the path. The watcher
  says what is wrong instead, and starting it again with the right value fixes it.
- **The place is opaque outside the adapter**, as the tag is, so workflow state still
  knows nothing of tmux. It could not go in the tag: a running session's recorded tag
  would no longer match after an upgrade, and the session would count as gone.
- **I385 covers sessions already running at an upgrade** from the first pass that sees
  them. Until then, and for a start that tmux did not answer, no place is known, and a
  watcher that looks elsewhere takes the session for ended as before.

## Evidence for I290

The idea rested on two rollouts. All Codex rollouts of this workspace's sessions (819
files, read with a script of this effort that is not kept) hold 46 rejections:

| Codex | In the script's own output | In a later `wait` |
| --- | --- | --- |
| 0.172.0 | 1 | 0 |
| 0.173.0 | 5 | 0 |
| 0.177.4 | 2 | 5 |
| 0.179.0 | 1 | 32 |

Two findings changed the design. Most rejections now arrive in the output of a `wait`,
since the review outlasts the script's first answer, so the reader follows the script's
cell. And 37 of the 46 are reviews that did not finish in time, which give no reason, so
the item says that rather than "rejected". In 41 of the 46 the script names its command as
`cmd: "…"`. For the other five the item quotes the script. The format is in
`docs/agent-harnesses.md`, part 4.

## Results

Each test failed before its change:

| Test | Failure before |
| --- | --- |
| `derive`, "derive is refused for a branch whose worktree directories…" | `Missing expected exception` |
| `launch-waits`, "a start takes no place an older launch…" | `started …-demo-4-worker-L2` where it should wait |
| `launch-waits`, "…a parked launch in it holds no place" | the unforced start did not wait |
| `tmux-unreachable`, "a watcher that looks for tmux at another path…", with no server there and with another one | the participant was `offline`, not `running` |
| `denials`, the reader's four tests and `[stopped]` | written against a stub that reads nothing: no command named |
| `writer`, "an input whose session ended its turn without deciding…" | the reason named no command |
| `cli-standing`, "a delegate reads its answers again…" | attention had no `--note`; with that fixed, the handoff named no `--answers` |

`start-again`, "a launch keeps where its session was found…" was written after the code it
tests, to cover the record a launch makes before any pass.

## Left open

- A command that Claude Code's or agy's own permission check denies is not named. Their
  formats were not looked at.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: reproducing each fault before its fix.
- `superpowers:test-driven-development`: a failing test before each fix.
- `engineering-journal`: this entry.
