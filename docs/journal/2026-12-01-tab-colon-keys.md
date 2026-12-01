---
status: shipped
opened: 2026-12-01
updated: 2026-12-01
prs: [53]
beta_skills: [pr-guide]
---

# Label the console's tabs :1, :2, …, open dialogs' drafts rendered, and rename the docs text-only check

## Goal

Changes the developer asked for on 2026-12-01 (Callboard task
`callboard.61`):

- Each tab showed its number ("1 workstreams"), but pressing `1` does
  not open it; `:1` does. The developer: "show the tab as :1, :2, :3,
  instead of 1, 2, 3 to make the command more intuitive."
- Dialogs opened a draft document in its text box. The developer: "open
  the popup with any kind of draft in preview mode, not edit mode."
- Added later the same day, through the lead: `callboard verdict <task>
  text-only accept|return` read as "accept that it is text only", the
  opposite of what it does. The check catches a docs task changing
  behavior (code, configuration, build). Rename it `behavior-change
  accept|reject`, keeping the old form as an alias. And an acceptance
  must carry forward: the check judges the whole branch at every new
  head, so the developer accepted the same files again for each revision
  of callboard.56 (c943d69, then 108cf64).

The entry follows the single-PR lifecycle.

## Decision Criteria

From the task brief, written before the work. It ships when the tabs
read `:1 workstreams` through `:6 agents`, every other view number shown
for typing reads the same way, dialogs open drafts rendered with `i` to
edit, and `npm run check` passes. For the rename: the new verb accepts
and rejects, the alias works and names the new form, stored rows stay
readable, and after an acceptance a docs-only commit and a commit to an
accepted file raise no item, while a new code file raises one listing
only it.

## Scope

In: the tab labels; the `:7` error's view list; every dialog that opens a
draft document (the PR-body approval dialog, a queued task's brief, an
idea's edit form, and the new-task form's brief when it starts from one);
the dialogs' help lines and the `?` help; the page tests; the design
docs (`docs/design-m1.md`, `docs/design.html`). For the rename: the CLI
verb and its alias, the attention item, the console's `:verdict` and
help, the stored rows, and acceptance by file (`src/docs.ts`,
`src/view.ts`, `src/cli.ts`, `src/console.ts`, `src/db.ts`).

Out: the reply boxes (a question's answer, the PR dialog's comment, an
idea's answer), which are for writing and keep opening on the text box.
The idea answer dialog's brief and the report dialog were already
rendered and are unchanged. `docs/board-mock.html` is the early mock and
keeps its old labels. The CLI shows no view number, so it is unchanged.

## Design and Implementation

The tabs and dialogs are all in `src/console.html`.

- **Tabs.** `tabLabel` returns the view's key from `viewKey` (the same
  `:N` the help and every message use) apart from the label, and
  `renderTabs` draws the key in a `span.key`, colored as the help's keys
  are. The tab stays one button, so a click opens the view as before.
  The `:7` error lists the views as `:1 workstreams, …`.
- **Editor.** Two options. `opens: 'preview'` (with `preview`) opens the
  editor on its rendered view whenever it has text or is a kept draft
  (even one you emptied, which renders as "Empty: i or the edit button
  writes it."), and on the text box for a fresh empty one, so an empty
  new-task brief is still ready to type into. `kept` (or a draft found under the editor's `draft` key) marks
  the text as a draft from an earlier opening; a note, "unsaved edits,
  kept from when you last had this open", shows while it differs from
  the text it started from and goes once the edits are undone or
  saved. `focusView()` focuses the view showing; the preview is
  focusable, so the dialog's keys (`i`, `p`, `e`, `d`) work at once.
  Opening rendered records no cursor, so the first `i` leaves the cursor
  where the browser puts it.
- **Dialogs.** The approval dialog's body, a queued task's brief
  (`:brief`), an idea's brief in its edit form (`e`), and the new-task
  form's brief open rendered, with the focus on the rendered text, so
  `i` edits at once rather than typing into the form's first field. The
  brief dialog, the idea edit form, and the new-task form gain `p`; the
  idea edit form gains `i`, `p`, `e`, and `t` (the title). Each help line says the draft
  opens rendered and which key edits it.
- **The rename.** The check, its stored kind, the attention item
  (`[behavior-change]`), and every text name behavior change. `verdict
  <task> behavior-change accept|reject` decides it; `reject` is stored as
  `return`, as `skills return` is, so decisions keep one vocabulary.
  `text-only accept|return` runs as before and first prints `text-only is
  now behavior-change; next time run: callboard verdict <task>
  behavior-change accept|reject`. The console's `:verdict` takes both.
  `openDb` renames stored rows (`renameTextOnly` in `src/db.ts`): the
  checks and decisions, the `notified` keys already pushed, `take_backs`
  item keys, and docs-return handoff and relay triggers, so nothing is
  checked, pushed, or sent again under the new name.
- **Acceptance by file.** A failed check now stores its files
  (`docs_checks.problems`, JSON, one entry per file with the lines
  attention shows). `decisionOf` accepts a check the developer did not
  decide when every file it lists is in the set of files the developer
  accepted on any commit of the task. Otherwise attention and the
  docs-return prompt list only the files outside that set, and say how
  many accepted ones they leave out. A failed row stored before
  `problems` existed is handled by whether the developer decided it. An
  undecided one is checked again from its commit, since its detail may
  be cut off at 4,000 characters before the last files (round 1 found
  that reading the detail could hide a new file past the cut); when the
  commit is gone its files are unknown, and nothing covers it but the
  developer's own decision. A decided one keeps only the files its
  stored detail names and is never checked again or rewritten (round 3
  found that a fresh check, under a classifier changed since, such as
  TypeScript removed, could widen an acceptance to files the developer
  never saw); files past its cut are left open. A file's line in that
  detail counts only when exactly one split leaves a path and a whole
  reason and git confirms the commit changed that path; a commit that
  changes a path with a line break (a file, or a rename's source, which
  round 7 found the rename's reason prints), or one that is gone, yields
  none
  (round 5 found that a file named `config.json: changes code
  notes.txt.bak` was read as `config.json`). This
  replaces the
  exact-change carry-over (a hash of every changed line, `identity`, no
  longer written): that version also caught a later change inside an
  accepted file, such as code commented out by a new comment opener,
  which file coverage gives up. The developer asked that a commit
  touching an accepted file raise no item.

## Evidence

`test/console-page.test.ts`: the tabs' text and their `key` spans, a
click on a tab, and the `:7` error; the approval dialog opening rendered
with the focus on the preview, then `i`; a body left unsent opening
rendered with its edits and the note, which undo clears; a queued task's
brief opening rendered, `i`, `p`, and the kept draft's note; the idea
edit form and the new-task form from an idea opening their brief
rendered with the focus on it, `i` pressed where the focus is; an
emptied brief left unsaved opening rendered as empty, with the note;
the new-task form with no brief opening on the text box.

`test/e2e-docs.test.ts`: the new item text and action; `behavior-change
accept` clearing the item; `behavior-change reject` and the alias
`text-only return` reaching the send-back path, the alias naming the new
form; `behavior-change return` refused. `test/docs.test.ts`: after an
acceptance, a docs-only commit and a commit to accepted files are
covered, a new code file brings the item back listing only it (with the
count left out), and rejecting it sends only that file back; an
a check stored before files were and decided keeps only the files its
cut-off detail named, and stays unrewritten; an undecided one is checked
again, so a new file past its cut is listed; one whose commit is gone
needs the developer's own decision; and an old acceptance whose check
would now list more files (a classifier change) covers only what it
listed then; an old acceptance of a file whose name holds ": " and a
reason's words covers that file and never the shorter `config.json`; one
of a commit that changes a path with a line break, as a file or as a
rename's source, covers nothing.
`test/migration.test.ts`: `openDb` renames the stored checks, decisions,
pushed keys, taken-back items, and handoff triggers, twice over.

## Outcome

Shipped on branch `tab-colon-keys`, which merges this entry. Review
converged at round 9 on 7780e84. `npm run check` passed at each revision
(380 + 126 + 1 tests at the last). Each criterion is met:

- The tabs read `:1 workstreams` through `:6 agents`, and the `:7`
  error lists the views the same way; the CLI shows no view number.
- The PR body, a queued task's brief, an idea's brief, and the new-task
  form's brief open rendered, with the focus on them, and `i` edits; a
  kept draft, an emptied one included, opens rendered with the unsaved
  note.
- `callboard verdict <task> behavior-change accept|reject` replaces
  `text-only accept|return`, which still works and names the new form;
  stored rows, pushed keys, taken-back items, and handoff triggers are
  renamed when the database opens.
- An acceptance covers its files on later commits: a docs-only commit
  and a commit to an accepted file raise no item, and a new code file
  raises one listing only it.

Review rounds 1 to 7 hardened the carry-forward for checks stored
before files were: an undecided one is checked again from its commit,
and a decided one keeps only the files its stored detail names for
certain (round 1: a cut-off detail; round 3: a classifier changed since
the decision; round 5: a file name holding ": " and a reason's words;
round 7: a line break in a rename's source). Round 1 also fixed the
forms' initial focus and the emptied draft.

The trade-off stands as the developer asked: an acceptance by file no
longer notices a later change inside an accepted file, which the
exact-change carry-over did. If that is missed in practice, a later
task could show such changes as a note under the item without holding
convergence.

## Skill Feedback

### pr-guide (beta)

- **Friction** — asked to draft PR #53's body; the skill says not to
  impose a fixed word count, while the developer's standing preference
  is a body under about 400 words with decisions first. The first draft
  ran 521 words; it was cut to about 410 by keeping one paragraph per
  review location and moving the review-round detail to this entry.
- **Confirmation** — ranking "where to look" by the consequence of a
  missed defect put the legacy-acceptance code first, ahead of the
  larger but mechanical console changes, which matched where four of
  the seven review findings had been (the other three: the forms'
  focus, the emptied draft, and stale design text).

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — PR #53's body.
