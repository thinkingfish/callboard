---
status: open
opened: 2026-12-16
updated: 2026-12-16
prs: []
---

# A comment sent from the answer dialog is never lost without a word

Callboard task `callboard.170`. Single-PR lifecycle: branch
`lost-console-comment`.

## Goal

On 2026-12-06 (22:09 to 22:20 local) the developer sent a comment on Q193,
a re-asked PR body, from the console's answer dialog. It never reached
Callboard, and nothing said so. A send must reach the console or fail
visibly, with the text kept.

## Evidence

- The console's action log, in memory, held no entry for the attempt, yet
  held those from before it (Q188, answered 06:03:21Z). So the console had
  not restarted, and it never took in the request: a refused action is
  logged too.
- The dialog's code on main (`8fc4cb6`) is what it was then, apart from
  other dialogs added beside it.
- Probes of the page in `test/console-page.test.ts`'s harness, on main:

| Probe | Request sent | What the page said |
|---|---|---|
| Q7 replaced by Q9 under the dialog, then Send | yes | the console's refusal, draft kept |
| a redraw throws, then Send | **no** | "Sending…", with no error |
| Send, Esc, then the request fails | no reply | `E: Failed to fetch`, until the next message |
| edited body approved, advisor checking, Q7 replaced by Q9 | approval only | "you approved your edited body"; the comment's draft deleted |

- The redraw: `runAction` called `render()` before `fetch`, outside its
  `try`. One way to make it throw is in the page itself: `pruneConvos`
  read the tasks of a board that is only its error, when the conversation
  of an answered question was open.

### What this explains, and what it does not

The brief's suspect, a dialog bound to a replaced item, is not the cause:
that send reaches the console. The second and third rows each leave what
was seen, no entry in the log. Which of them happened on 2026-12-06 is not
known. The error board that makes `pruneConvos` throw is sent only before
a console's first board, and that console had not restarted, so that
trigger was not the one; another redraw error, or a request the browser
held and then dropped after the dialog was closed, fits. Nothing recorded
the page's side.

## Decisions

- **Fix every silent path found, not one guess.** `redraw()` draws for
  code that has more to do, and reports a failure on the status line.
- **Esc while an answer goes closes the dialog but keeps following it**
  (`AWAY`). Holding the dialog open would trap the developer behind a
  console that does not answer.
- **The question's pane shows what is kept.** It reads the draft, so it
  covers causes not found here, and a reload.
- **A comment on a withdrawn PR-body question moves to its replacement.**
  It was kept under a question nothing could open. Edits to the old body
  do not move, since the new body is another text; the dialog says so.
- **Send stays enabled on a question that is gone.** Callboard decides,
  and its refusal shows.

## Outcome

Open: in review. Eight tests in `test/console-page.test.ts` fail on main
and pass here. The page was also run in headless Chromium through two
paths: closed while sending, then the request failed; and replaced while
open, then `Open Q9`.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — the probes above.
