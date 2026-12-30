---
status: shipped
opened: 2026-12-29
updated: 2026-12-30
prs: [205, 210]
beta_skills: [pr-guide]
---

# Linked numbers, task counts, and a notice that moves nothing

Callboard task `callboard.229`. Single-PR lifecycle: the branch
`question-number` merges it.

## Goal

Three changes to the console the developer asked for on 2026-12-29:

1. Work with a second number the developer uses elsewhere (a question's, a
   PR's) shows both in its heading.
2. The stale-board banner moves into the workspace bar, takes no room, and
   stops coming and going with each build.
3. An initiative's title line counts its tasks.

## Evidence

- The brief's measurement: 12 builds in 45 s, 3.2 to 3.9 s each, at a load of
  20 on 16 cores. The banner showed for any build over 3 s, so it flashed with
  nearly every one, though the board was never older than about 8 s.
- Reproduced in `test/cli-console.test.ts`. Before the change, the second of
  a run of 4 s builds failed it with
  `build 2, {"building":4,"age":13,"error":null,"restarted":null}`.
- **Where a build's time goes** (for I95), from a CPU profile of five builds
  of the real board, read-only: 16 open tasks, 465 sessions, 788 KiB of
  JSON, at a load of 31. A build took 2.0 to 2.8 s. By where it waits:
  38% in child processes (nearly all `git`) and 41% in SQLite reads. By
  what asks:
  - 23%: whether a task that another waits for has merged (`mergedInto` in
    `src/queue.ts`). It runs `git` for each, once for attention's `[ready]`
    items and again for the task's own lines.
  - 23%: the agents view, mostly each session's use read by its own query.
  - 14%: repositories, mostly the verdict on each worktree.

## Design

### Numbers

- **One rule for both views.** `itemRef` (`src/core/attention.ts`) shows an
  item's own number when the same letter and number, such as Q306, X3, D4,
  H5, W6 or L12, appears in both its key (Callboard's internal ID for the
  item, such as `decision:Q306`) and its action (the command it suggests).
- **Correction, 2026-12-30.** This entry said that launch numbers were always
  left out and listed S12 among the numbers shown. The code has not changed.
  For launch L12, all three alerts include L12 in the key and text.
  The `launch-failed` action uses `retry` with the participant's ID, so its
  heading omits L12. The `launch-unconfirmed` and `launch-ambiguous` actions
  include `launch abandon L12`, so their headings show it. A `signal-rejected`
  key and action have a number without a letter, so its heading omits it.
  A `submission-warning` key can contain S12, but its action omits it.
  [callboard@b1e70c9:src/core/attention.ts:59](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/core/attention.ts#L59) · [callboard@b1e70c9:src/view.ts:971](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/view.ts#L971) · [callboard@b1e70c9:src/view.ts:973](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/view.ts#L973) · [callboard@b1e70c9:src/view.ts:975](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/view.ts#L975) · [callboard@b1e70c9:src/view.ts:1129](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/view.ts#L1129) · [callboard@b1e70c9:src/view.ts:950](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/view.ts#L950) · [callboard@b1e70c9:src/writer.ts:1472](https://github.com/thinkingfish/callboard/blob/b1e70c9784f20e801af9f5ffadf6baac7d000b0f/src/writer.ts#L1472)
- **The order is task, item, PR**: `[decision] callboard.229 · Q306 · #198
  draft`. An item of no task shows its number in place of the old `-`.
- **A PR's state is a word** (`draft`, `merged`, `closed`; nothing while it is
  open and ready), so it never depends on color. The board carries the text
  (`prRef` in `src/prwatch.ts`), and the page and the terminal print it.
- **`tidText` was not the one place.** It also names tasks where a PR number is
  noise. Left without one: the usage and agents tables, ideas' task lists,
  the digest and memory lists, the "waits for" choice, a repository's PR rows
  (which start with the number), session panes, the fold of waiting sessions,
  and pushes.
- **A click on the number opens the PR only.** Enter still opens the task, even
  just after such a click.
- **Search is `:e`.** `:e #198` and `:e Q306` open the task, since `/` searches
  repositories only. Two repositories can both have a #198; it then names
  both tasks. Closed tasks are not on the board, so it does not find them. A
  workstream or repository named `q123` or `#198` still opens by its name, and
  a message says how to reach the PR or question of that number.

### The notice

- It is positioned out of the bar's flow. The room for it is kept clear of
  the workspace's name at all times, so a long name wraps the same way with
  and without it.
- It is drawn in reverse: dark red on the white every workspace color already
  carries at 4.5:1. The old tint was too close to some of the colors.
- A click, `!`, or `:notice` opens the full text over the board. Reload sits
  beside the short text, and Tab goes from one to the other. Closing the
  notice, or any key that is not its own, gives the keys back to the board.
- The most serious goes first: connection lost, page outdated, build failed,
  worker stopped, board old. The full text has them all, except that a
  lost connection stands alone, since nothing else is known then.
- A screen reader hears the full text when it comes or changes, not each time
  the age grows.
- An all-workspaces console has the same bar, so nothing differs there.

### When it shows

- **At 30 s of age,** the brief's figure, kept. The oldest a board gets
  between builds of length b is 2b plus the pause: 12 s with builds of 4 s,
  and 14 s when nothing changes, since a page's board is rebuilt every 10 s. A
  build has to take over 12 s before that reaches 30 s, three times the
  slowest one measured. Other figures were not tried on a real console.
- **Where every build takes that long**, a 30 s rule alone would flicker
  again. Once the notice shows, it goes only when a board comes that will not
  be old again before the next one can replace it. A unit test runs build
  lengths from 0.5 to 60 s and sees at most one change for each.
- **A page opened on a board nobody was watching** says how old it is until the
  first build ends. That is true, and the developer could act on it.

### The pause

- As long as the last build took, at most 5 s: a core is busy half the time.
- A change can now take up to three build lengths to show (the running build,
  the pause, the next build), where it took two: about 12 s with builds of
  4 s.
- A request that waits for a fresh board, and a page's own action, skip it.
  `BOARD_WAIT_MS` (15 s) is unchanged.

### Counts

- `16 open · 9 running, 7 queued · 220 closed`. The words add up to the open
  tasks (`countWord` in `src/board.ts`).
- queued and planned wait for another task. One with nothing left to wait for
  is ready, and one held back is held.
- parked, converged, finished, and no-go count under their own words. Every
  other started task is running, whoever has the turn.

## Validation

- Unit tests for the page, the board, and the notice's timing, and two tests
  of a real console: 4 s builds with changes that never stop, and what skips
  the pause.
- In headless Chromium, with made-up boards: at 1280, 700, 375, and 320 px,
  with four names from 3 to 33 characters, in a task and with a dialog open,
  every pane, scroll position, and text box stayed put as each kind of
  notice came, opened, and went. It found one shift the unit tests could not:
  the status line's "reconnecting" wrapped onto another line, so it now says
  "lost". The three themes were looked at in screenshots, at 1280 and 375 px.
- Not tested: a real phone, a real screen reader.

## Outcome

Shipped in PR #205, which merges the branch `question-number`.

- The review converged in round 3 on 0da0ed1. Round 1 had two findings, both
  fixed there: a closed notice kept the focus, so the next Enter opened it
  again, and `:e q123` no longer opened a repository of that name.
- CI's first run, on 0da0ed1, passed its unit and CLI job and failed one of 170
  end-to-end tests: `test/e2e-park.test.ts` still expected a parked task's
  heading without its PR's number. The heading was right, and 2ef77e8 corrects
  the test.
- On 2ef77e8, the type check, every unit and CLI file, `test/e2e-park.test.ts`,
  and the 12 end-to-end files that check a heading and had not run locally
  pass. Thirteen others passed on 8364b9b.
- The full check did not run locally; CI runs it on the PR. When this entry
  closed, CI had not run on 2ef77e8.

Not measured: how the console behaves in daily use with the pause between
builds, and whether 30 s is the best figure. Faster builds are I95.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: "Report validation at its actual strength" kept in the body
  that CI had not finished, and CI then failed.
- **Friction**: the body names the commit its checks passed on, as the skill
  asks, so the next fix made the approved text out of date.

## Appendix: Skills Invoked

- `superpowers:test-driven-development`: the failing tests came first.
- `superpowers:receiving-code-review`: the findings of review round 1.
- `pr-guide` (beta): the PR body.
- `engineering-journal`: closing this entry.
