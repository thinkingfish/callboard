---
status: shipped
opened: 2026-12-30
updated: 2026-12-31
prs: [238]
---

# The console keeps what you typed and selected

Callboard task `callboard.262`. Single-PR lifecycle: the branch
`console-keeps` merges it. Nine ideas about the web console, one commit
each, but for I350 and I502, which share one record of the page's state.

## Goal

A refresh of the console costs the developer nothing, a task opens from
where it is shown, and an attention item says plainly what it asks.

## Decision criteria

Each idea was first shown to be a problem on `9d1f6d3` by a test that fails
there. All nine were, so none is left out.

## Evidence

- **I502, a redraw.** The page kept the focus as a place in the list. An
  item that arrived above the selected one took the selection. This is the
  loss the developer saw.
- **I502, a reconnect.** A console that restarts can first send a board that
  is only an error. The page then drew no panes, and set the focus to the
  first one. The picked idea was lost the same way.
- **I502, a reload.** Nothing of the view was kept.
- **I350.** The message box, the idea forms, the message dialog, and the
  title, name, and workstream dialogs kept no draft, and no dialog opened
  again.
- **I167.** The dialog looked for the asker among the board's tasks, which
  hold only active initiatives'. An outside asker on the board was, the other
  way round, never said to be outside.

Checked in headless Chromium against the real page, with a small server that
sends boards, an error board, and another version. That found one fault the
tests' stand-in for a browser could not: after an error board the item was
selected, but out of sight. It has a test now.

## Decisions

- **One record of where you are** (`callboard.place`). It holds the view, the
  keys of the panes in order, the dialog open, and the conversations. A
  redraw, a reconnect, and a reload all select by it: the same key, else the
  next one still there, else the one before.
- **It is in `sessionStorage`**, so each tab has its own place, and a new tab
  starts afresh. Drafts stay in `localStorage`, as before.
- **The message box under a session is the page's own.** It is read from
  storage once. After that a redraw puts back what this page holds, so
  another tab's draft for the same session never replaces it, nor an older
  text when storage is full. The review found this.
- **A form keeps only what you changed**, so a value that changed elsewhere
  since is not put back.
- **A dialog whose action is on its way is not opened again** by a reload:
  the board says how that ended, and the draft is kept. Once the action
  settles and the dialog stays open, it is one to open again.
- **A page older than the console reloads by itself**, once for each version
  of the console, after ten seconds without a key, click, or scroll. It does
  not while a dialog, question, search, or command line is open, a message
  is typed in a session in view, text is marked, or an action is on its way.
- **Marked text** still holds back the redraw of the panes, as before. What
  does redraw (a key you press, the message line, a dialog) marks the same
  text again.
- **I268: steps are read from the action's text** (`actionSteps` in
  `src/core/attention.ts`), not made by each of some sixty builders. The
  text already marks them, everything that reads `action` keeps working, and
  a new item needs nothing. A cut never falls inside quotes, parentheses, or
  a placeholder. It reads a quoted path as the shell does, so one with an
  apostrophe stays whole too.
- **I269: the asker takes the question and its context apart**
  (`callboard ask "<question>" --context "<text>"`). Finding the question in
  free text fails when there are none, or several. A question asked without
  context shows as it was written, set apart from what Callboard adds.
- **I111: a click on a workstream or repository goes in**, as the idea
  proposes, so there it no longer only moves the focus. A double click
  goes in once.
- **A digest is served by its number** (`GET /api/digest`, within the
  console's workspace). Opening one is the read that takes it off the board,
  so a reload had nothing to open it from. The advisor's briefing found this;
  the test had reloaded with a board from before the read.
- **The page does not reload itself while it holds text that storage does
  not**, in any view: a draft storage refused, or one another tab wrote over.
  The briefing found this too.
- **What you sent stays as sent.** While an action is on its way, the boxes
  and choices that sent it take no change, a session's message box included.
- **Each form owns its draft** (`Drafts.own`). It drops only what it kept
  itself. Another tab's draft stays, and so does one written in the same
  dialog, opened again before the first reply. The review found four ways to
  lose one while drops went by the key alone.
  A text storage refuses is held in the page, apart from what storage has:
  it opens again there, and gives the form no claim on what is stored.
- **A launch plan waits for the dialog you have open.** It comes up once that
  closes, also after a reload.

## What changed on the page

- A dialog with a kept draft says `unsaved edits, kept from when you last had
  this open`, with an `undo my edits` button.
- On a page older than the console, an open dialog says so under its
  workspace strip, with a `Reload` button.
- In workstreams and repositories, panes and task rows show a hand, and
  panes brighten their border under the pointer.
- An attention item shows `run` or `cli` beside its first step, and `then` or
  `or` beside each later one.
- A question stands in a box of its own with a line at its left; its context
  is below it.
- In the writer's pane in Agents, the docs task that Enter opens is marked.

## Left as it is

Text on the command line, or in the repository search before Enter, is not
kept by a reload.

## Skill roster

- `superpowers:test-driven-development`: used for each idea.

## Skill feedback

None: the skill's defaults held.
