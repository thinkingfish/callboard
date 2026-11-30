---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [17]
---

# Read, edit, and approve a PR body in a console dialog

## Goal

Let the developer answer a PR-body approval from the console instead of
the command line. Until now a converged task's author asked with
`callboard ask --task T "PR body ready: <path> …"`, and the attention pane
showed only the file's path. The developer approved skills-mcp.3's body
this way on 2026-11-29 (Q7) and found the body "not really readable from
the attention tab's … pane". They asked for an action that opens a dialog
where they can edit the body and approve it, or write a comment, after
which the pane acts like a terminal on the author's session. This is
Callboard task `callboard.26`.

The entry follows the single-PR lifecycle: it opens with the
implementation and closes in the revision that merges.

## Decision Criteria

From the task brief, written before the work (kept outside the
repository; summarized here). The change ships when:

- `ask --kind pr-body --file` stores a copy, and the copy does not change
  when the file does;
- Approve with and without edits, and Send comment, produce the right
  answer text and versions;
- the dialog keeps its drafts when cancelled;
- the pane switches to the author's session afterwards;
- a page test renders hostile Markdown safely;
- the editor component is reusable, and the Markdown renderer has no
  dependency and never uses `innerHTML` on document text;
- `npm run check` passes, and `docs/design-m1.md` and `docs/design.html`
  describe the change.

Done when a converged task's author asks with `--kind pr-body`, the
developer reads the rendered body in attention, presses `a`, edits a
sentence, and approves, and the author receives `open it` with the path
of the developer's version while the pane shows the author's session.

## Scope

In: a question kind (`pr-body`) and a document carried with it;
`answer --approve`, `--comment`, and `--body`; the rendered attention
pane; the answer dialog for every question; the conversation pane after
an answer; the author's briefing and answer prompt.

Out: other document kinds; the change brief's PR pane (callboard.25) and
starting tasks from the console (callboard.21), which are to reuse the
editor; agent lanes, which #16 (callboard.23) added and which already
keep `answer` in the developer's lane.

## Evidence

- `test/documents.test.ts` (8 tests, no tmux): the copy survives edits to
  the file before and after the pass that ingests it, and is read-only;
  `ask` refuses a bad kind, a kind without a file, a file without a kind,
  and an empty or missing file; Approve without edits answers `open it`
  and saves no version; Approve with edits saves `v2-developer.md` and
  answers with its path and "1 line removed, 1 added"; Send comment, with
  and without edits, and an approval with a note; a plain question takes
  `--comment` but not `--approve`, and an agent session cannot answer;
  the briefing and answer prompt; the line diff.
- `test/console-page.test.ts` (10 new tests, run in a VM with a DOM
  stand-in): the renderer's elements and links; hostile Markdown
  (`<script>`, `javascript:` and `data:` links in several spellings,
  quoted attributes, raw HTML in tables and headings) yields only the
  renderer's own elements, links only to http(s) or mailto, and no event
  attributes, and ten inputs of up to 64 KiB built to make a parser
  rescan the text each render in under a second; the page source contains
  no `innerHTML`; the PR-body pane; Approve with and without edits; Send
  comment; the plain question's dialog; drafts kept on Esc and Cancel,
  with `localStorage` and with storage that throws; a failed answer
  keeping the dialog open; the pane becoming the author's session and
  leaving when the stage changes or the developer leaves attention.
- `test/e2e-console.test.ts`, new test: a fake author asks with
  `--kind pr-body`, edits the file after asking, and the board still
  carries the original; the console's `answer` action approves an edited
  body; version 2 is saved; and the author's session shows
  `Answer: open it. Use the body at <home>/documents/Q1/v2-developer.md exactly`,
  which the console's screen mirror also returns.
- Review round 1 (codex-reviewer) found three defects, each now covered
  by a test: a conversation zoomed with `o` was never polled; two
  questions with the same body shared one rendered element, so one pane
  went blank (the page tests' DOM stand-in now moves a node on append,
  as a browser does); and an unchanged approval did not tell the author
  which copy was approved. `test/documents.test.ts` now follows that
  case through the generated answer handoff.
- Run: `npm run check` passed before review (100 unit and 65 end-to-end
  tests), after the round-1 fixes (102 unit and 65 end-to-end), and after
  rebasing onto #16 (102 unit and 74 end-to-end).
- Run: headless Chromium against a scratch Callboard home showed the
  rendered body, the dialog, the diff, and the drafts restored from
  `localStorage` after Esc. With fifteen attention items the body's pane
  was a fifteenth of the width and unreadable, so document and
  conversation panes now take at least 55% of the row.

## Design and Implementation

- `ask` reads the file when it runs and sends its text through the spool
  as `question_kind` and `doc` (the spool's own field is `kind`).
  `ingestAsk` stores the question and version 1 in one transaction:
  a `documents` row and a read-only file under
  `<home>/documents/Q<n>/` (`src/documents.ts`).
- `answer Q<n> --approve [--comment T] [--body F|-]` and
  `--comment T [--body F|-]` compose the answer text in
  `src/core/document.ts` and save the developer's version, only when the
  body changed, in the transaction that records the answer. Plain-text
  answers work as before. `answer` and `answered` are in the developer's
  lane from #16, flags included; an earlier revision of this branch had
  its own refusal for them, dropped when rebasing onto #16 so that one
  message refuses them.
- The console's `answer` action accepts the dialog's form and passes the
  body on stdin; the request limit is now 512 KiB.
- `src/board.ts` adds each decision's question (kind, text, asker, and
  the stored copy) to its attention item.
- `src/console.html` adds `MD.render`, a line diff mirroring the core's,
  `Editor`, the answer dialog, and conversation panes. A conversation
  keeps the question's place in the attention view after the item
  resolves, and is dropped when the developer leaves attention or the
  task's stage changes from what it was once the answer was recorded.
- The author's briefing gains the PR-body approval steps and the
  client-name check (worded "client", since #16's lanes test names its
  other client `customer`). The answer prompt of a PR-body question names
  Callboard's copy of the body the developer answered about (their
  version, or version 1 when they approved it unchanged), because the
  author's file may have changed after it asked; review round 1 found
  that an unchanged approval named no copy at all.

## Outcome

Shipped on branch `decision-dialog` (PR #17): `callboard ask --kind pr-body --file`
with a fixed copy of the body; `callboard answer --approve`, `--comment`,
and `--body`, which save the developer's version and name it; the
attention pane rendering the body as Markdown; the answer dialog for
every question, built on the reusable `Editor`; and the pane switching to
the asker's live session after an answer. Agent review converged at
round 3 on `15212e4`, after round 1's three findings were fixed.

## Derived Documents

- `docs/design-m1.md`: "Questions that carry a PR body" under the web
  console, and the stored data.
- `docs/design.html`: the console section.

## Deferred or Reopen Items

- "Leaves it" is read as leaving the attention view; moving focus to
  another pane keeps the conversation. Revisit if the developer meant the
  pane.
- An answer to a question from a session Callboard does not know is
  recorded but not delivered, as before; the dialog says to reply in that
  terminal too.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
