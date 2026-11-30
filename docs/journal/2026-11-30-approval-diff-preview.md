---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [38]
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

- `test/codediff.test.ts` (9 tests, no tmux): the latest converged
  commit; `--numstat -z` with binary files and renames; a patch split
  into files with header, hunk lines, and status (modified, added
  binary, deleted); cutting off per file, in all, and where git's
  output was cut short; lockfile and generated-file names; a block's
  path from renames, deletions, names with a space or a tab, and mode
  changes; and, against a real repository, a file replaced by a
  symlink shown as its deletion and its addition while the renamed,
  binary, mode-changed, tab-named, and modified files after it keep
  their own lines; a type change cut inside its addition, inside the
  addition's first line, and before it; and, against a real repository
  with a lowered byte cap, a symlink replaced by a large file, alone and
  before another file, with the addition marked cut.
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
  `e` does nothing while the body is unchanged, undoing your edits
  from the edits view returns to the editor, and undoing them from the
  preview redraws it with the original; the diff view's names,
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
- **Splitting and cutting.** `src/core/codediff.ts` is pure. The first
  revision paired each numstat entry with the `diff --git` block at the
  same position, on the claim that git emits one block per entry in the
  same order. Review round 1 refuted that: a file that becomes a
  symlink has one numstat entry and two blocks (the old file deleted,
  the new one added), so every later file got its neighbor's lines,
  and the last file's change went missing, with nothing marked cut.
  Each block is now matched to its file by path (the rename or copy
  target, else the `+++` or `---` name, else the `diff --git a/P b/P`
  line, unquoting git's C-quoted names), and a file with two blocks is
  shown as its two halves, numstat's removed lines on the deletion and
  added lines on the addition. A file whose block cannot be found shows
  as cut, never with another file's lines. It separates the header
  from the hunks, and cuts off
  past 1,500 lines of one file or 4,000 in all. The patch read stops
  at 4 MiB; the block in progress then is dropped rather than shown
  partly. Review round 3 found that dropping it could hide a cut: when
  the dropped block was the second half of a type change, the first
  half alone looked like the whole change, and nothing was marked cut.
  The dropped block's first line, when whole, now names its file: if
  it repeats the last whole block's line, that file shows both halves,
  the second cut with no lines. When even that line was cut, the file
  of the last whole block is marked cut. A patch cut short always
  marks the whole view cut. Each cut file carries a note naming
  `git -C <repo> diff <base> <commit> -- <path>`, and the whole view
  names the command without a path.
- **The views.** `Editor` (`src/console.html`) now holds a list of
  views — edit, an optional Markdown preview (`MD.render` on the text
  as it is), any views the dialog adds, and edits against the original
  — shows one at a time, and marks its button `aria-pressed`. Leaving
  the text box saves its selection and scroll position, and coming back
  restores them; the text box is hidden, never rebuilt, so its text and
  the draft saved on each input are untouched. A change to the text
  from outside the box (**undo my edits**) redraws the preview too:
  review round 1 found the first revision left the edited body in the
  preview while the original was the one Approve would send. The approval dialog adds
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

Shipped on branch `approval-diff-preview`, which merges this entry.
Every decision criterion above is met, by the tests under Evidence: in
the approval dialog `d` shows the code diff at the commit the body is
approved for, naming it and the base; `p` shows the edited body
rendered; `e` shows the developer's edits once there are some; and `i`
returns to the editor with the text, cursor, and draft unchanged. The
endpoint is read-only, refuses another client's question, and says when
the commit is not in the repository. No dependency was added.

Review (codex-reviewer, review-exchange bridge) took five rounds.
Round 1 found two defects: pairing numstat entries with patch blocks by
position misassigned every file after a type change, and **undo my
edits** left the preview showing the discarded body. Both were fixed in
`524ef5e`. Round 3 found that a byte-capped patch could drop a type
change's second half without marking anything cut; fixed in `e2db7b0`.
Round 5 converged on `e2db7b0`, after rerunning the reviewer's
real-git reproduction at the default cap.

Verification: `npm run check` passed on `524ef5e` (290 unit tests, 113
end-to-end tests, and the leftover check). On `e2db7b0` it passed except
one admission-timing test in `test/runner.test.ts`, which this change
does not touch and which passed, 14 of 14, when that file ran alone.

## Deferred or Reopen Items

- Generated files are recognized by name only. Reading
  `linguist-generated` from the commit's `.gitattributes` (`git
  check-attr --source`, git 2.40 and later) would catch the rest.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
