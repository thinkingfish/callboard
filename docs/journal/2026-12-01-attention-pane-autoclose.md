---
status: shipped
opened: 2026-12-01
updated: 2026-12-01
prs: [51]
---

# Close an answered conversation by itself; delegated items as a banner

## Goal

After the developer answers a question from the console's attention view,
the question's pane becomes the asker's live session (the conversation
pane), where the developer can watch it act and type a follow-up. Typing
there holds the session until the developer releases it. Once the
conversation was over, the pane stayed until the developer pressed `-` or
Backspace, so a finished item stood in the way of the next one. On
2026-12-01 the developer asked: "close the pane in attention tab when the
session is (answered) and released."

The same day the developer asked that the "delegated to lead" pane in
attention "should be a banner at the bottom, not its own pane": it took a
pane's room and a place in the `j`/`k` order.

This is Callboard task `callboard.60`. Lifecycle mode: single-PR.

## Decision Criteria

Written after the work started, from the task brief. Each is refuted by a
page test in `test/console-page.test.ts` that fails:

1. A conversation whose question is answered (its item gone from the
   board) and whose session holds nothing typed closes on the next board
   update, focus goes to the item that followed it (or the list's top),
   and the status line says "Q7 answered and released: back to
   attention".
2. It stays while a hold remains, while its input has focus, and while
   its input holds a draft.
3. `-` and Backspace still close it at any time.
4. Attention lists no pane for delegated items; a banner below the panes
   carries the summary, with ⚠ when one comes back soon, and a click
   opens the delegated view. `j` and `k` skip it.

## Scope

In: `src/console.html` (the conversation's close, the banner, help text),
its page tests, `docs/design-m1.md`, `docs/design.html`.

Out: the CLI's `callboard attention`, which keeps its one summary line;
the board's data (`delegatedSummary`, `typed`), which already carried what
the page needs.

## Design and Implementation

- **When it closes.** `closeFinishedConvos` in `src/console.html` runs in
  `applyBoard`, before the panes are drawn, in the attention view only. A
  conversation closes when its question's item is gone from the board,
  its session has no `typed` hold, and `typingTo` is false: the input for
  that session has focus, or `drafts` holds text for it. A board held
  back by a text selection (`holds`) skips it; the next board runs it.
- **Never held closes too.** The brief says "released by the developer,
  or never held". So a conversation the developer did not type into
  closes on the first board that has the answer, which usually arrives
  within a second or two. Pressing `i` before then (focus in the input)
  keeps it open.
- **A message sent, the hold not yet seen.** `sendTyped` clears the input
  and its draft, but the hold the message makes reaches the board only
  when the session's hook reports the prompt. Without a guard, a board in
  between would close the pane just after the developer followed up.
  `sendTyped` marks the conversation `awaiting`; it then stays until a
  board shows the hold, which clears the mark, and after that until the
  release. The mark is per send: review round 1 found that the first
  version used the historical `held` flag, so a send after an earlier
  hold and release closed on the next board. A session that is no longer
  the task's closes regardless.
- **Focus.** `S.focus` counts in the panes last drawn, which
  `renderPanes` keeps as `shownKeys`; by the time the check runs, `B` is
  already the new board, whose order can differ. Focus stays on the
  focused pane's key when it is still shown; when it is gone (the closing
  conversation, or an item the same board dropped), it goes to the first
  pane after it in `shownKeys` that is still shown, else the top. `o`
  turns off when the focused conversation closed. Review round 1 found
  that the first version read the focused key from the new board's order,
  so a board that also dropped an earlier item moved focus one pane on.
- **Message.** "Q7 answered and released: back to attention" when the
  page saw a hold on the session; "Q7 answered: back to attention" when
  it never did.
- **Delegated banner.** `summaryPane` and `attEntries` are gone; attention's
  panes are the developer's items only. `renderDelegatedBar` fills
  `#delegated-bar`, between the panes and the status line, with one
  button: `B.delegatedSummary`, then ": see :3", prefixed with ⚠ (and in
  the hold color) when a held item is `near`. A click opens the delegated
  view. The bar is outside `#panes`, so the layout, focus, and `j`/`k`
  never see it, and a board update redraws it even while a selection
  holds the panes.

## Evidence

`node --test test/console-page.test.ts`: 72 tests pass, including five
new ones (two from review round 1, each failing on c38304c) (closes after answer and release, and when never held; stays
while focused, drafted, or sent-but-not-yet-held; focus stays on another
pane) and the rewritten delegated test. Two earlier conversation tests now
hold the session or keep a draft, since without one the conversation
closes on the board they apply. `npm run check` passes (typecheck, and
every unit and end-to-end file).

## Outcome

Shipped on branch `attention-pane-autoclose`, which merges this entry.
Review converged at round 3 on 12847dd, after round 1's two findings
(the per-send hold and focus counted in the drawn panes) were fixed. Each
criterion is met and checked by a page test in
`test/console-page.test.ts`:

1. "a conversation closes by itself once its question is answered and
   the session released, and focus goes to the next item": closed after
   the release, and on the first board with the answer when never held;
   focus on the item that followed, or the top; the status line's text.
   "focus stays on the pane you were on when the same board closes a
   conversation and drops another item" covers focus when the board also
   drops an item.
2. "a conversation stays while you are typing in it, while it holds a
   draft, and after you send until the hold shows", and "each message
   sent keeps the conversation until its own hold shows, after an earlier
   hold and release too". The held case is in the first test above.
3. "after you answer, - returns from the conversation to the list, first
   turning off o" still passes, with a draft keeping the conversation
   open until `Backspace` closes it.
4. "attention shows delegated items in a banner below its panes, not a
   pane, which opens the delegated view": no `att:delegated` pane, the
   banner's text with and without ⚠, `j` staying on the developer's
   items, and a click opening the delegated view.

`npm run check` passed on both revisions. Not verified: the banner's
look and native focus in a real browser; the page tests use a DOM
stand-in.

## Deferred or Reopen Items

- If the developer finds the never-held close too quick (the pane gone
  before the agent is seen acting on the answer), a short grace after the
  answer would keep it; the brief asked for none.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
