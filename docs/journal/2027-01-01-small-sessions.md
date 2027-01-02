---
status: shipped
opened: 2027-01-01
updated: 2027-01-02
prs: [264]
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
cell, and only that one: another script may run the same command meanwhile (round 1 of
the review). And 37 of the 46 are reviews that did not finish in time, which give no reason, so
the item says that rather than "rejected". In 41 of the 46 the script gives its command
after `cmd:`. For the other five, and for a command put together from parts
(`"git " + verb`), the item quotes the script: the first part alone could name another
command (the advisor's point B504.2). The format is in
`docs/agent-harnesses.md`, part 4.

## Results

Each test failed before its change, with the command shown:

| Command and test | Failure before |
| --- | --- |
| `npm test -- test/derive.test.ts`, "derive is refused for a branch whose worktree directories…" | `Missing expected exception` |
| `npm test -- test/launch-waits.test.ts`, "a start takes no place an older launch…" | `started …-demo-4-worker-L2` where it should wait |
| the same run, "…a parked launch in it holds no place" | the unforced start did not wait |
| `npm test -- test/tmux-unreachable.test.ts`, "a watcher that looks for tmux at another path…", with no server there and with another one | the participant was `offline`, not `running` |
| `npm test -- test/denials.test.ts test/writer.test.ts`, the reader's four tests, with a `src/denials.ts` whose reader did nothing | no rejection was found: `null` in place of the text |
| the same run, "an input whose session ended its turn without deciding…" | the reason named no command |
| `npm test -- --test-name-pattern='stopped. names' test/denials.test.ts`, with `[stopped]` in `src/view.ts` not looking for a rejection | the item had no sentence about it |
| `node --test --test-name-pattern=I301 test/cli-standing.test.ts`, with `src/` as before the change | attention had no `--note`; with that fixed, the handoff named no `--answers` |
| `npm test -- test/launch-waits.test.ts test/denials.test.ts`, on the revision of review round 1, "a start leaves each older launch the place…" | the start with a limit of 3 did not wait |
| the same run, "a script that ended takes no other script…" and "two commands that differ only past what is shown…" | no rejection was found |
| `npm test -- test/denials.test.ts`, on `ff15f7fe`, "a command a script puts together is the script…" | the item said `did not run: git.` |

The `[stopped]` test also failed in the first run of `denials`, but on its own setup: no
pass had run, so there was no item at all (`Cannot read properties of undefined`). That
showed nothing of the fault. The setup was fixed once the code was in, and the run in the
table was made in round 1 of the review.

`test/start-again.test.ts`, "a launch keeps where its session was found…" was written after
the code it tests, to cover the record a launch makes before any pass. With that line set
to `null`, it fails.

## Left open

- A command that Claude Code's or agy's own permission check denies is not named. Their
  formats were not looked at.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging`: reproducing each fault before its fix.
- `superpowers:test-driven-development`: a failing test before each fix.
- `engineering-journal`: this entry.
