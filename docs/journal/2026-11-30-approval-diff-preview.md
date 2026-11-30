---
status: open
opened: 2026-11-30
updated: 2026-11-30
---

# Show the code change and the rendered body in the PR-body approval dialog

## Goal

Let the developer check a PR body against the change it describes, and
read it as collaborators will, without leaving the console's approval
dialog. Until now the dialog (`src/console.html`, "Q<n> · approve the
PR body for <task>") showed the body only as raw text in an editor, and
its one extra view, `diff` (`d`), showed the developer's edits against
the author's draft. To read the code, the developer left the dialog for
a terminal. The developer asked for this on 2026-11-30; it is Callboard
task `callboard.42`.

The entry follows the single-PR lifecycle: it opens with the
implementation and closes in the revision that merges.

## Decision Criteria

From the task brief, written before the work. The change ships when, in
the approval dialog:

- `d` shows the task's code diff at the commit the body is being
  approved for, naming the commit and the base;
- `p` shows the edited body rendered as Markdown, unsaved edits
  included;
- `e` shows the developer's edits, offered only once there are some;
- `i` returns to the editor with the text, cursor, and draft unchanged;
- the endpoint is read-only, refuses another client's task, and reports
  a commit that is not in the repository;
- tests cover the endpoint and the switching, with no new dependency,
  and `npm run check` passes.

## Scope

In: recording the commit with a PR-body question; a read-only diff
endpoint; the dialog's four views; the help line; the design docs.

Out: syntax highlighting; word-level diffs; reading `.gitattributes`
(`linguist-generated`) to find generated files; a diff for plain
questions, which the endpoint would serve but the dialog does not offer.

## Evidence

- `test/codediff.test.ts` (5 tests, no tmux): the latest converged
  commit; `--numstat -z` with binary files and renames; a patch split
  into files with header, hunk lines, and status (modified, added
  binary, deleted); cutting off per file, in all, and where git's
  output was cut short; lockfile and generated-file names.
- `test/e2e-console.test.ts`, one new test against a real repository
  and console process: an `ask --kind pr-body` on a converged task
  records the converged commit, and plain or unconverged questions
  record none; `GET /api/diff` returns the files, counts, header, and
  lines from the merge base (excluding a commit made on `main` after
  the fork); after the branch moves on and converges again, the diff
  stays at the commit asked about; a question with no recorded commit
  falls back to the latest converged commit and says so (`recorded:
  false`); a commit missing from the repository and an unconverged task
  are said in place of the diff; another client's question and an
  unknown one are both `404 no question Q<n> for client acme`.
- `test/console-page.test.ts`, three new tests in the VM page harness:
  `p`, `d`, and `e` each show one view with its button pressed, `i`
  and a second press go back, the cursor is restored, the diff is
  fetched once per dialog, and the text and kept draft are unchanged;
  `e` does nothing while the body is unchanged, and undoing your edits
  from the edits view returns to the editor; the diff view's names,
  counts, collapsed lockfile, colored lines, header, and cut-off notes,
  and the message for a missing commit; the brief dialog's edits view
  under `e`. The existing approval test now presses `e` for the edits
  view.
- Checked by hand in headless Chromium against a scratch Callboard home
  (2026-11-30): the preview rendered an unsaved `## Testing` section;
  the diff showed three files with `package-lock.json` collapsed; after
  `p`, `d`, `e`, `i` the text box had focus, its selection (5–9) was
  restored, and the typed text was there.

## Design and Implementation

- **Which commit.** A PR body is about the task's converged commit when
  the author asks, as status shows it ("review converged at round N
  (commit …)"). Questions had no commit, so `ingestAsk`
  (`src/engine.ts`) now records it in a new column,
  `questions.commit_sha`, for a `pr-body` question: the converged
  round's commit when the prediction is converged, else the latest
  reviewer round signed converged, else none. A question asked before
  this change has none, and the endpoint falls back to the latest
  converged commit, which the view says.
- **The endpoint.** `GET /api/diff?question=N` (`src/console.ts`)
  checks the question's client like every console read, reads the
  thread for the round number, and runs `codeDiff`
  (`src/codediff.ts`): `git cat-file -e` for the commit; the merge base
  of the commit with the base branch, taken against both
  `refs/heads/<base>` and `refs/remotes/origin/<base>` when present
  (`git merge-base C L O` picks whichever the commit joined last, so a
  stale local `main` does not pull others' commits into the diff);
  then `git diff --numstat -z -M` and the patch, with config that could
  change their shape (`diff.noprefix`, `color.ui`, external diff
  drivers, textconv) overridden. The commands run in the task's
  primary checkout; its worktrees share the objects. Nothing is written
  and the tick lock is never taken.
- **Splitting and cutting.** `src/core/codediff.ts` is pure: it pairs
  each numstat entry with its `diff --git` block (git emits both in
  the same order), separates the header from the hunks, and cuts off
  past 1,500 lines of one file or 4,000 in all. The patch read stops
  at 4 MiB; the block in progress then is dropped rather than shown
  partly. Each cut file carries a note naming `git -C <repo> diff <base>
  <commit> -- <path>`, and the whole view names the command without a
  path.
- **The views.** `Editor` (`src/console.html`) now holds a list of
  views — edit, an optional Markdown preview (`MD.render` on the text
  as it is), any views the dialog adds, and edits against the original
  — shows one at a time, and marks its button `aria-pressed`. Leaving
  the text box saves its selection and scroll position, and coming back
  restores them; the text box is hidden, never rebuilt, so its text and
  the draft saved on each input are untouched. The approval dialog adds
  the code-diff view, which asks the endpoint the first time it shows
  and keeps the answer for the dialog's life. Files are `<details>`
  sections, open unless the name looks like a lockfile or generated.
  Added and removed lines use the existing `.diff .add` and
  `.diff .del` colors; the strikethrough `.diff .del` draws on prose is
  turned off for code, where it made removed lines hard to read.
- **Keys.** `p` preview, `d` code diff, `e` your edits, `i` the editor;
  a view's key again returns to the editor. The queued-task brief
  dialog, which uses the same editor, moved its edits view from `d` to
  `e` so the same key means the same thing in both dialogs.

## Outcome

Implemented and tested; in review. The outcome remains open until the
change merges.

## Deferred or Reopen Items

- Generated files are recognized by name only. Reading
  `linguist-generated` from the commit's `.gitattributes` (`git
  check-attr --source`, git 2.40 and later) would catch the rest.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
