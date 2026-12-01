---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [42]
---

# Remove shadow review; Esc goes up a level

## Goal

Remove shadow review, the console's shadow view and the CLI's review
commands, because the developer no longer judges Callboard's
predictions. This is Callboard task `callboard.45`. The developer decided
it on 2026-11-30: "I think we can drop the shadow tab now, I don't find
reviewing this aspect of callboard necessary anymore", then "we can drop
the shadow commands".

Shadow review is how M1 earned trust in the predictions before delivery
was turned on ([console shadow review](2026-11-29-console-shadow-review.md),
[shadow scope](2026-11-30-shadow-scope.md)). Delivery is now on for the
developer's initiatives, and the tab listed hundreds of unjudged
predictions.

The same task makes Esc go up a level in the console. A scope addition
from the developer, relayed by the lead during the task, fixes Tab
completion in the ideas view.

Mode: single-PR. The entry opens and closes in the implementation PR.

## Decision Criteria

From the task brief, written before the work. Done when:

- the console has no shadow tab, and the remaining tabs are numbered
  without a gap;
- relaying for initiatives with delivery off still works, under new
  names, and the old names still work;
- the review commands (`shadow list`, `mark`, `unmark`, `review`,
  `report`) are gone;
- Esc closes one layer at a time, ending with a zoom level;
- `npm run check` passes.

## Scope

In: `src/core/views.ts`, the shadow view in `src/console.html` (tab,
panes, keys, `:shadow`, help rows), the `shadow` action and `GET
/api/shadow` in `src/console.ts`, the board's shadow lists and counts
(`src/board.ts`), the review commands and their help in `src/cli.ts`, the
`[relay]` item's text (`src/view.ts`), the Esc key, Tab completion for
idea commands, their tests, `docs/design-m1.md`, `docs/design.html`, and
one line in `docs/report-m1.md`.

Out: recording predictions (the engine delivers from them); the stored
marks, which stay in `predictions` with no migration; the term "shadow
mode" for an initiative with delivery off, which the CLI still uses
(`delivery on|off`, `initiative list`, `status`); the
`[callboard shadow relay]` nonce a relayed prompt carries, which is
data the typed-prompt hold matches, not a command name.

## Evidence

- Relaying was never reachable only from the shadow view. The `[relay]`
  attention item carries the commands (`relayDue` and the item in
  `src/view.ts`), and in the console `a` on it shows them as a shell
  command (`consoleAct`'s default case in `src/board.ts`). So no new
  path to relay was needed; the item's text now names the new commands.
- Only `src/cli.ts` and `src/board.ts` imported `src/review.ts`, and only
  `src/review.ts`, `src/board.ts`, and `src/console.ts` imported
  `src/core/shadow.ts`. `close --all` used `stdinLines` from
  `src/review.ts` to confirm.
- `predictions.delivery` is written by `recordPrediction`
  (`src/engine.ts`) and was read only by the shadow review. It is still
  written, so no schema changes.

## Design and Implementation

**Removed.** `src/review.ts` (the review loop and cards) and
`src/core/shadow.ts` (`judge`, the suggestions) are deleted, with their
tests (`test/shadow.test.ts`, `test/e2e-shadow-scope.test.ts`) and the
shadow tests in `test/board.test.ts`, `test/console-page.test.ts`,
`test/e2e-console.test.ts`, and `test/e2e-restart.test.ts`.
`stdinLines` moved to `src/stdin.ts` for `close --all`. The board no
longer carries `shadow`, `shadowAll`, `counts.shadow`, or
`counts.shadowHidden`. Views renumber through `CONSOLE_VIEWS`: agents is
now `:6`; the help's numbers come from `data-view` spans and its Tab
cycle from `VIEWS`, so nothing in the page names a number by hand.

**`callboard shadow` with a removed subcommand** exits 2 with "shadow
list was removed with the shadow review: Callboard no longer asks you to
judge its predictions. To relay a prompt with delivery off: callboard
relay show <task>", so a habit or a script gets an answer rather than a
usage line.

**Relaying, renamed.** `callboard relay show <task>` (was `shadow
prompt`) and `callboard relay done <task> <trigger>` (was `shadow
relayed`). The old names run the same code after printing "callboard
shadow prompt is now callboard relay show" to stderr, so a prompt piped
to the clipboard stays clean. The `[relay]` item, the prompt's last line,
the refusal for a stale trigger, `pref show`, and the help name the new
commands. Both are developer actions in `LANES`, like the old ones; the
read lanes for `shadow list|report` are gone.

**Esc.** `zoomOut` in `src/console.html` serves `-`, Backspace, and Esc.
Layers close one per press, top first: a text box (the keydown listener,
or `dialogKey` inside a dialog), then a dialog, then help or the
repository search, then a zoom level. The command line and the search
bar handle their own Esc, as before. At the top level Esc only clears the
message line. In attention, which has one level, Esc leaves `o` or a
conversation as `-` does; with neither, `-` says there is nothing to zoom
out of, and Esc stays quiet. The search bar's Esc still closes the whole
search in one press, since the bar is the search. The help row reads
"- Backspace Esc", and the key hint reads "- Esc zoom out".

**Tab in the ideas view (added during the task).** The developer found
that "Tab completes" did not work there: Tab switched views. Two causes:

1. A command that stopped for one more argument (`:queue I6` when the
   idea's initiative has several repositories) printed "(Tab completes)"
   after the command line had closed, so Tab was the view switch.
   `askMore` now reopens the line with what was typed and a space, with
   the hint under it (`S.cmdHint`, cleared when the line closes). `q` on
   such an idea does the same, and the keydown listener stops the key
   that opened the line from typing itself into it. `:take` with nothing
   to take does the same. Errors such as `E94: no repository nope in
   view` no longer mention Tab, since the line is closed by then.
2. `names()` had no completions for idea commands, and most did not exist
   on the command line: only `:queue` did. `:accept`, `:done`, `:drop`,
   `:reopen`, `:label`, `:split`, and `:e I<n>` now run what the ideas
   view's keys run, for a named idea or the picked one. `names()` takes
   the words typed so far: each command offers the ideas it can act on
   (`IDEA_COMMANDS`), `:queue I<n>` then offers that idea's repositories,
   and `:label I<n>` the labels in use, less those typed. `:done x` is
   refused with what `:done` takes; the agent's `done` signal is still
   not a console command.

## Outcome

Shipped. Branch `drop-shadow-tab` merges it. The implementation is
commit e607534, which the reviewer (`codex-reviewer`) converged on in
round 1 with no findings. `npm run check` passes at that commit
(measured, 2026-11-30): typecheck clean, 302 unit tests and 116
end-to-end tests passing, 0 failing, and the leftovers check passing.
Every decision criterion above is met.

The criteria are covered by these tests:

- tabs `:1` to `:6` with no gap, `:shadow` refused, and the help's view
  numbers matching the tabs: `test/console-page.test.ts`;
- relaying under the new and old names, and the `[relay]` item's text:
  `test/e2e-restart.test.ts` and `test/e2e-console.test.ts`;
- each removed review command refused with a pointer to `relay show`:
  `test/e2e-restart.test.ts`;
- Esc's order of layers, and Tab completion and the idea commands:
  `test/console-page.test.ts`.

## Derived Documents

- `docs/design-m1.md`: "Relays in shadow mode" rewritten for the new
  names; "Judging predictions" replaced by "Shadow review, removed on
  2026-11-30"; the console's views, keys (Esc), and the ideas view's
  commands updated.
- `docs/design.html`: the review paragraphs replaced, the view list
  renumbered.
- `docs/report-m1.md`: one line saying the review commands were removed
  on 2026-11-30.

## Deferred or Reopen Items

- The stored marks (`predictions.mark`, `mark_reason`, `mark_note`,
  `marked_at`) are kept and unread. Dropping the columns would need a
  migration, which the brief ruled out.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
