---
status: shipped
opened: 2026-12-02
updated: 2026-12-03
prs: [71]
---

# Callboard pushes and opens the PR with the approved body

## Goal

The developer, 2026-12-02: "I also wonder if we should make the lead do all
the Github related work instead of having the author do it, given the lane
restrictions and the fact we often close the author/reviewer while PR is
outstanding, but the lead is usually around." The lead proposed Callboard
itself instead (the watcher runs outside lanes with the developer's `gh`
credential, needs no handoff, and does not depend on a hand-started lead
session); the developer agreed on the PR number: "your recommendation on PR
number makes sense."

Move the mechanical GitHub steps of a pair task out of the author's session
into the watcher: after the developer approves a PR body, Callboard pushes the
converged commit, opens the PR with exactly the approved title and body,
records it, and pushes each later converged commit. Callboard task
`callboard.70`. Lifecycle mode: single-PR.

Added 2026-12-03 by the developer, through the lead: a converged task whose
branch has no commits beyond its base gets no PR-body question; it gets one
decision instead, close with no PR or send it back.

## Decision Criteria

Written after the work started, from the task brief:

1. After the developer approves a PR body, the PR opens with no step by the
   author: the branch is pushed, the PR carries the approved title and body
   byte for byte, and Callboard watches it.
2. Each later converged commit reaches the PR with no step by the author. No
   push is ever forced; a refused push is an attention item with the command.
3. A failed push or `gh` call is an attention item with the error and the
   command to run by hand; Callboard does not retry it on its own.
4. A body edited on GitHub is shown to the developer with its difference.
5. No docs-only commit for the PR number.
6. An open PR-body question never holds a newer submission's review (idea I54).
7. An author in a lane, or a parked task, gets its PR opened all the same.
8. A converged branch with no commits gets the close-with-no-PR decision and
   never a PR-body question.

## Scope

In: the watcher's push, PR creation, and body updates (`src/publish.ts`);
the approval recorded on the question; when PR-body questions are raised;
the author's prompts after convergence; attention items for failures and
edited bodies; `callboard pr retry|restore|keep`; the PR number in
`callboard journal`; AGENTS.md's journal rule; the design note.

Out: merging (the developer's, or the lead's under the merge grant); review
comments on the PR (unchanged: `[pr-review]`).

## Evidence

- On 2026-12-01 and 2026-12-02 authors edited PR bodies on GitHub after the
  developer approved them; the lead found one by hand on 2026-12-02.
- An open PR-body question held a newer submission's review (idea I54):
  every open question held the exchange (`predict`'s `question` hold).
- A laned author has no credential (callboard.48), and a parked or dead
  author (callboard.68) cannot push.

## Design and Implementation

See `docs/design-m1.md`, "After convergence: to an open PR, and watching it".

- **The approval is recorded.** `questions.approved_doc` names the document
  version the developer approved: their edit, or the asker's copy. It is set
  by `answerWithDocument` (console, `answer --approve`, the advisor's clean
  check) and by a typed `open it`. Existing approvals are backfilled from
  their answer text. A PR-body question now carries the PR's title
  (`ask --kind pr-body --title`), which the developer approves with the body.
- **Publishing** (`src/publish.ts`, run each pass for every pair task, with
  delivery on or off, parked or not): with an approved body and the latest
  submission converged, push that commit with `git push origin
  <commit>:refs/heads/<branch>` (no terminal prompt, never `--force`), then,
  with no PR yet, `gh pr create --body-file <approved copy>`, recorded as
  `callboard pr` records one; with a PR open and a newer approval, `gh pr
  edit`. A commit that does not descend from `origin/<branch>` is refused
  before trying: it would need a force push. Each attempt is a `publishes`
  row; a failed one waits for `callboard pr retry` or for the work done by
  hand (the item clears once `origin/<branch>` is the commit, or the PR is
  recorded).
- **Edited bodies.** The watcher reads the PR's `body`; attention's
  `[pr-body-edited]` shows the lines that differ from the approved body.
  `pr restore` puts the approved body back; `pr keep` saves GitHub's as the
  developer's version and approves it.
- **When the question is raised.** A PR-body question no longer holds the
  review. It waits (`status = 'waiting'`) while a submitted revision's
  review has not converged; a newer submission sends an unanswered one back
  to waiting; it is raised again, for the new converged commit, when that
  review converges, before the first submission too; at a convergence with
  no commits it is withdrawn. A task with no review has nothing to wait
  for, so its question is open. A newer PR-body question withdraws an
  unanswered older one.
- **A branch with no commits** (added 2026-12-03). At a convergence whose
  commit is where the branch forked from its base, Callboard drafts nothing
  and publishes nothing: it asks the developer one question itself, on the
  author's behalf (`kind = 'no-pr'`), which, like a PR body, does not hold
  the review. `close it` closes the task at once
  with the reason `no PR: <branch> has no commits beyond <base>`; any other
  answer reaches the author as the task sent back. A branch that gains
  commits takes the usual steps at its next convergence.
- **The briefing's push rule.** A pair task's "Developer preferences"
  section no longer tells its sessions to ask before every push: it says
  Callboard pushes the task's branch and they never do, and `push.policy`
  covers any other push. The private-name line asks for `private-check
  --file` on the PR body before its approval is asked for; the branch is
  checked by Callboard before each push.
- **The PR number and the journal.** Picked: the entry's `prs:` is filled
  when the entry is closed in the merging revision, which now comes after
  the PR opens. Callboard's journal prompt goes once the PR is open and asks
  for status, branch, and `prs: [N]` in one docs-only commit, which replaces
  both the old close commit before the PR and the `prs:` catch-up after it.
  Filling it at merge was rejected: Callboard would have to commit to the
  base branch, outside any review. Until the entry closes, `callboard
  journal` in the developer's shell shows the number Callboard recorded.

### Review round 1 (2026-12-03)

The reviewer found six holes, all fixed in the same branch:

- An answer that starts "open it" or "close it" but adds a condition was
  taken as consent, and Callboard acts at once. Only "open it" or "close
  it" alone, or the dialog's approval, counts; the backfill of old answers
  uses the same rule (`approves`, `closesWithNoPr` in `src/core/document.ts`).
- The developer's edit of a body was published without the private-name
  check the author ran on its draft. The approval now checks the approved
  title and body, and the publisher checks again before `gh pr create` or
  `gh pr edit`.
- A PR could open on someone else's commit: Callboard trusted its own
  earlier push. It now pushes the converged commit again just before
  creating the PR, which git refuses if the branch moved.
- A body asked before the first submission was approvable, and could be
  published for an empty branch. A pair task's body question now waits for
  a converged review, an empty convergence withdraws it, and the publisher
  skips an empty branch.
- A no-PR decision could close newer work. It is keyed by review round,
  withdrawn when it no longer fits, and checked again when answered.
- A later push hid an earlier failure to open the PR from attention. The
  item is now chosen per operation.

### Review round 3 (2026-12-03)

The reviewer found five more, all fixed:

- The approval rule still matched the text the console writes, so a typed
  answer copying it ("open it. Use the body at … exactly") approved a body
  the developer never chose. Typed text now approves only as "open it"
  alone; the console and `--approve` are recorded by their flag. The
  backfill of old answers names the developer's saved versions by path
  (`approvedBefore`) instead of parsing free text.
- `pr restore` put the approved body back without the private-name check.
  It now checks the body against the PR's repository and refuses on a hit.
- Callboard checked private names against origin's fetch URL but pushed
  wherever the push URL went, and trusted its own push for what GitHub
  holds. It now refuses a push URL naming another repository before the
  first push, and before `gh pr create` asks GitHub for the branch's head
  and refuses unless it is the converged commit.
- A failed push was cleared when origin moved past it, though someone
  else's commit had moved it. Only Callboard's own later successful push,
  or origin at the commit, clears it now.
- When the review thread could not be read, a pair task's PR-body question
  opened instead of waiting. It waits.

### Review round 5 (2026-12-03)

Four more, all about where Callboard publishes, all fixed:

- The push before `gh pr create` skipped the destination check, so a push
  URL changed after the first push sent the commit there. Every push is
  checked now.
- Git pushes to every push URL of origin, and the check read only the
  first. It reads them all (`get-url --push --all`), and one ineligible
  URL refuses the push.
- A new body for an open PR, and the approval of one, were checked for
  private names against origin, not the PR's repository. Both use the PR's
  repository now. The commit check's saved result also counted for any
  origin; it is kept for the repository it was checked for.
- The destination error showed origin's URLs as configured, a token in
  them included, and stored that text. URLs lose their user and password
  in that text and in git's push errors.

### Review round 7 (2026-12-03)

Two more holes in where Callboard pushes, both fixed:

- With a PR open, a later commit was pushed wherever origin pointed now,
  so with origin moved to another repository the PR stayed on the old
  commit while Callboard recorded the push. Pushes now go only to the
  PR's repository. A push to a path on this machine likewise counted
  without GitHub having the commit; it now counts only once GitHub's
  branch head is the commit.
- An origin URL Callboard cannot read (an ssh host alias for both fetch
  and push) skipped the private-name scan, as its visibility was "none",
  and was still pushed. Callboard now pushes only to a GitHub repository
  it can name.

### Review round 9 (2026-12-03)

Three more, all fixed:

- The PR's repository was read from its URL, which names the base. A PR
  recorded by hand from a fork, or from another branch, would have
  Callboard push the task's branch where the PR does not follow it. The
  watcher now reads the PR's head repository and branch, and Callboard
  pushes only when they are the task's branch in origin's repository.
- With a local push URL, a hand push moved `origin/<branch>`, and
  Callboard took that as GitHub having the commit. It no longer trusts
  `origin/<branch>` when a push URL is a local path: only a push it
  checked with GitHub counts, or the open PR's head as the watcher reads
  it.
- After a failed check, Callboard reset `origin/<branch>`, which could
  undo a fetch made meanwhile elsewhere. It no longer rewrites the ref.

### Review round 11 (2026-12-03)

Two more, both fixed:

- After a failed push to a local mirror, removing the mirror made
  `origin/<branch>`, which git had moved to the commit, count as pushed
  again, so the failure vanished and a retry did nothing while the PR
  stayed behind. With a PR recorded, only the PR's own evidence counts
  now: its head as the watcher read it, or a push Callboard made to its
  head branch since it was recorded.
- After a successful push Callboard still set `origin/<branch>`, which
  could undo a fetch made elsewhere meanwhile. It never writes the ref
  now; it asks the watcher to poll the PR at once instead.

### Merge of main (2026-12-03)

At the lead's request, origin/main (bacb8c3: the writer, #62, and short
agent names, #64) was merged in b446296, keeping both sides of each
conflict. A writer's docs task is a pair task, its writer the author and
its editor the reviewer, so it is published like any other; a test in
`test/e2e-docs.test.ts` shows Callboard pushing a docs task's branch and
opening its PR on the developer's approval. The writer session itself
never pushes.

## Outcome

Shipped on branch `callboard-pushes`, which merges this entry. The review
converged at round 13 on d7510f6, after findings in rounds 1, 3, 5, 7, 9,
and 11, all fixed on this branch (see the review sections above), and the
merge of main converged at round 14 on b446296. `npm run check` on the
merge: 519 of 519 unit and simulator tests and 197 of 197 end-to-end
tests passed, none skipped; the docs test added after that run passed in
its file (3 of 3).

Against the criteria, each shown by an end-to-end test with the fake
harness, the fake `gh`, and a bare repository standing in for GitHub:

1. Met. One approval pushes the branch and opens the PR with the
   approved title and body byte for byte, and Callboard watches it
   (`test/e2e-followup.test.ts`, "a converged task goes to an open PR that
   Callboard pushes and opens on the developer's one approval …").
2. Met. A later converged commit is pushed to the open PR; a rebased
   branch is never forced, and the developer gets the
   `--force-with-lease` command (`test/e2e-publish.test.ts`).
3. Met. A failed push or `gh` call is a `[publish]` item with the error
   and the command, tried again only on `callboard pr retry`
   (`test/e2e-publish.test.ts`, "a failed push and a failed gh pr create
   …").
4. Met. An edited body is shown line by line, and restored or kept
   (`test/e2e-publish.test.ts`, "a body edited on GitHub is shown …").
5. Met. The entry closes once, after the PR opens, with its number; no
   catch-up commit (`test/e2e-followup.test.ts`, the test in 1). This
   entry itself closes under main's flow, which asks before the PR opens,
   since that is the Callboard running this task.
6. Met. A PR-body question waits while a newer revision is under review
   and never holds it (idea I54) (`test/e2e-publish.test.ts`, "a PR-body
   question waits while a newer revision is under review …").
7. Met. A laned author with no credential, and a parked task, get the PR
   opened by Callboard (`test/e2e-namespace.test.ts`, "an author in a
   lane, with no credential, gets its PR opened …", run with bubblewrap,
   and `test/e2e-publish.test.ts`, "a parked task gets its PR opened …").
8. Met. A converged branch with no commits gets the close-with-no-PR
   decision and never a body question (`test/e2e-publish.test.ts`).

Not measured: none of this has run against GitHub itself. The first PR
Callboard opens after this merges is the first live run.

## Deferred or Reopen Items

- An origin URL that `normalizeRemote` cannot read (an ssh host alias,
  for fetch or push) is refused, even when it reaches the right GitHub
  repository; use the repository's GitHub URL, or push by hand. Reopen if
  a real remote layout trips it, by letting the developer name the
  repository an alias stands for.

## Appendix: Skills Invoked

- `engineering-journal` — this entry: opened, updated after each review
  round, and closed.

The effort spanned sessions whose earlier context was compacted; this
roster lists only what the record shows.
