---
status: shipped
opened: 2026-12-16
updated: 2026-12-17
prs: [148]
beta_skills: [pr-guide]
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

- **A lost reply is settled by the answer recorded, not by the question's
  status.** Review round 1: with an approval under the advisor's check, a
  comment sent and lost was told as sent, and deleted, once the approval
  answered the question. The timeline row now carries the answer, and the
  page compares (`recordedMine`). An answer with an edited body stays
  "cannot tell" (round 3): the recorded text names the body's file, not
  its content, and an earlier try may be the one recorded.
- **The text boxes are read only while an answer goes** (round 1), and
  text newer than what was sent is never dropped with it (`writtenSince`):
  it can still differ after a lost reply, or from another tab.
- **What is left of a question that is gone has a pane** (`leftPane`),
  since no item can show it. A moved comment is saved with the new
  question's body (round 1), so it moves on if that one is replaced too.
  Only the comment moves; a body edited there keeps its pane (round 3).
- **One rule, tested in random orders.** Rounds 1 and 3 each found more
  orderings of the same loss. The rule is now that text goes only when the
  page knows it was recorded, or once a dialog that said it was not is
  closed. `lostIn` in `test/console-page.test.ts` drives the dialog in
  random orders against a small model of the console. It found two more
  losses: an edited approval under the advisor's check when the question
  was replaced, and a repeated comment whose added edits
  `callboard answer` does not record but reports as a success. It
  then picked only steps that can act, since the first version, at the 60
  seeds the suite then ran, missed the losses of round 3.
- **Compared to the character, and one owner at a time.** Round 5: two
  tries that differed only in a line's indentation were taken for one, and
  a dialog opened again during the advisor's check was settled both as
  open and as closed. The page now compares the exact text, and a dialog
  opened again answers for its text alone until it closes. The
  random-order test had missed both: its comments never differed only in
  spaces, and it looked only at text that was sent. It now has such
  comments, and checks that a dialog which closes by itself holds nothing
  unrecorded. On the round-5 page 4 of 600 seeds fail, the first of them
  seed 163, so the suite runs 200 (`CALLBOARD_TEST_DIALOG_SEEDS`); 5,000
  pass here.

## Outcome

Shipped in PR #148 from the branch `lost-console-comment`, which merges
it. What is sent from the answer dialog now reaches the console, or stays
on the page with a notice until the developer has seen it was not recorded.
Which path lost the comment on 2026-12-06 is still not known.

The review converged at round 7 on ef41d15, after findings in rounds 1, 3,
and 5; all eight were fixed. Verified on that commit:

- `callboard check --task callboard.170 --quick` passed on a clean tree:
  typecheck, 86 unit files, and 31 CLI files. The change's scope needs no
  end-to-end file. CI on the PR had not finished when this entry closed.
- The tests added to `test/console-page.test.ts` fail without the changes
  they cover and pass here. The one added to `test/board.test.ts` was not
  seen failing first.
- The page was run in headless Chromium on the first version only
  (6cc3dbb), through two paths: closed while sending, then the request
  failed; and replaced while open, then `Open Q9`. The later versions ran
  only in the tests' stand-in for the browser.

## Limits

- What you sent is tracked by the page, so after a reload only the draft
  is left: its question's pane shows it while the question is open, and
  nothing shows it once the question is gone.
- Text typed and never sent is a draft. It shows on its question's pane,
  and gets no pane of its own when the question goes.

Reopen, in a new entry, if text is lost in either way in use, or if a send
is lost again with no notice.

## Skill Feedback

### pr-guide (beta)

- **Friction** — the guide asks for `path:line` citations that state their
  commit. The body is fixed at approval while later revisions can move
  lines, so it names functions (`recordedMine`, `closeDialog`, `reopen`)
  instead.
- **Confirmation** — "a material limitation belongs in the opening" put
  the unknown cause of the original loss in the second paragraph, rather
  than in a limits list at the end.

## Appendix: Skills Invoked

Compiled after the session's context was compacted, so it may miss one.

- `superpowers:systematic-debugging` — the probes above.
- `superpowers:receiving-code-review` — the review rounds' findings.
- `review-exchange` — the author rounds.
- `pr-guide` (beta) — the body of PR #148.
- `engineering-journal` — this entry.
