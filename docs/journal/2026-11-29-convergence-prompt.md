---
status: shipped
opened: 2026-11-29
updated: 2026-11-29
prs: [19]
---

# Tell the author what to do after convergence, through to an open PR, and watch the PR

## Goal

When a reviewer converges, nothing reaches the author today. The developer
or the lead agent types each next step into the author's session by hand.
On 2026-11-29 they did it more than ten times across callboard.11 to .18,
.23, and skills-mcp.3: close the journal entry, draft the PR body and ask
for approval, push and open the PR, name the PR in the journal, push again
after the catch-up review, and rebase after an upstream merge. Each nudge
also put a typed-prompt hold on the session, which then had to be
released. Once the PR was open, nothing watched it: skills-mcp.3's author
was still waiting after its PR had merged ("the author in skills-mcp.3 is
not armed to monitor github PR activity", the developer).

This is Callboard task `callboard.27`, taken ahead of the rest of the
change-brief work (callboard.25) by the developer's agreement on
2026-11-29. Lifecycle mode: single-PR.

## Decision Criteria

From the task brief and the developer's addition, written before the
work (kept outside the repository; summarized here):

1. A pair task runs from convergence to an open PR with its number in the
   journal, and nobody types into the author's session. The developer
   answers one question: the PR body approval.
2. The convergence prompt goes once per converged round, through the
   handoff path (with a nonce, so no typed hold), and its content follows
   where the task stands: journal entry, PR body, or push to an open PR.
3. After the developer answers a PR-body question, the author is told to
   push, open the PR, record its URL (`callboard pr`), name it in the
   journal, and submit.
4. `privacy.names`, set only by the developer on the global or client
   layer, blocks a push of a public repository whose branch holds a listed
   name. A listed name appears only in the developer's unscoped view.
5. Callboard polls each task PR with `gh`, read-only, at most once per two
   minutes, plus once right after the task's own push. It tells the author
   when the PR merges or its checks fail (once per head), prompts a rebase
   when another merge makes it conflict, and raises `[merged]`,
   `[pr-closed]`, and `[pr-review]` for the developer only. A failing `gh`
   is shown once and backs off.
6. `npm run check` passes, with end-to-end tests for each of these.

## Scope

In: the prompts, the engine's decision, the `pr` signal and PR watcher,
`privacy.names` with `private-check` and `[private-name]`,
`submit --rebase-of`, status and console lines, docs. Out: forwarding PR
review comments to the author as rounds (the PR workflow task decides
that), closing a merged task by itself (the developer's, or a delegate's
once callboard.24 lands), and `ask --kind pr-body` (callboard.26).

## Evidence

Run (by the author, in this worktree): `npm run check` passed on the
first submission (87 unit, 69 end-to-end tests), again after review
round 1 (88 unit, 70 end-to-end tests, and the leftover check, in 187 s),
after round 3, after the rebase onto #16 (88 unit, 79 end-to-end
tests, and the leftover check, in 201 s), after the rebase onto #17 (108 unit, 80 end-to-end tests, and
the leftover check, in 210 s), and after the rebase onto #18 (122 unit, 82 end-to-end tests, and the
leftover check, in 228 s). The new end-to-end tests, with the fake
harness and a fake `gh` (`test/fake-gh.ts`):

- `test/e2e-followup.test.ts`: a task converges; the author closes the
  journal entry, asks for PR-body approval, and after the developer's one
  answer pushes, opens PR #7, records it, names it in the journal, and
  pushes the catch-up. Exactly one `journal`, `pr-body`, and `push`
  follow-up, each sent once, and no typed hold. `privacy.names` turns the
  convergence prompt into `private` (no PR-body ask) until the author
  rewrites the commit. The name appears only in the unscoped `attention`
  and `pref show`, never in the prompt, the log, a scoped view, or
  `private-check`'s output.
- `test/e2e-prwatch.test.ts`: failing checks prompt once per head, with
  `gh run view 4242 --log-failed`. Changes requested raises `[pr-review]`
  in client acme's view only and sends the author nothing. A merge tells
  its author to stop and raises `[merged]`, and the other open PR,
  reported conflicting, gets a rebase prompt. Its `--rebase-of`
  submission's review prompt carries the `git range-diff`, and the push
  prompt uses `--force-with-lease`. A closed PR raises `[pr-closed]` only.
  A failing `gh` is reported once (one `pr-watch-failed` event over three
  passes) and backs off.

Two existing tests listed every handoff kind and now see the `pr-body`
follow-up after convergence. `e2e-exchange` asserts that it is the only
thing sent after convergence; `e2e-prefs` filters to the exchange's own
kinds.

## Design and Implementation

- **Where the decision lives.** `ensureFollowUps` in `src/engine.ts` runs
  after the usual handoff. It works out the stage from git and the
  database, and creates one handoff per trigger key (`converged:<round>`,
  `pr-merged:<n>`, `checks:<head>`, `rebase:<head>`). `deliverPending`
  cancels a follow-up whose key is no longer current, so a new submission
  supersedes a pending convergence prompt. The text is in
  `src/core/prompts.ts`.
- **Stages at convergence.** In order: a private name in the converged
  commit holds every push (`private`); an open PR gets the reviewed
  commits pushed (`push`, with `--force-with-lease` when the commit does
  not descend from the PR's head); a journal entry the branch changed whose
  status is not terminal is closed first (`journal`); otherwise the author
  drafts the PR body with `skills.pr-body` (default `pr-guide`), runs
  `private-check`, and asks (`pr-body`).
- **Only new convergences.** `followups_since`, recorded when the database
  is first opened by this version, keeps Callboard from prompting authors
  of tasks that converged before it existed.
- **The PR-body question** is recognized by `--kind pr-body` once
  callboard.26 adds it, or by the exact text the prompt gave the author
  (`PR body for <branch> is ready for your approval: …`). Its answer comes
  with the push-and-open steps, and with "revise and ask again" for an
  answer that asks for changes. Callboard does not interpret the answer.
- **Push approval.** Under `push.policy ask`, the PR-body question says
  that approving it also approves pushing after each converged review of
  the PR, so the PR-number commit needs no second question.
- **PR watcher** (`src/prwatch.ts`). It polls with `gh pr view --json
  state,mergedAt,mergeCommit,statusCheckRollup,reviewDecision,headRefOid,mergeable,latestReviews,comments`.
  `mergeable`, `latestReviews`, and `comments` are additions to the brief's
  field list: conflicts and human comments need them. A push shows as a
  move of the local `refs/remotes/origin/<branch>`. An unchanged poll
  (same fingerprint) only reschedules. A merge sets the other open task
  PRs in that repository due at once, so a new conflict is found on the
  same pass or the next. Bots and the developer's own `gh` login are not
  review news.
- **Private names** (`src/privacy.ts`, `src/core/privacy.ts`). The global
  and client lists are joined, not overridden. Every commit's own diff
  since the fork point is checked, because a push publishes every commit,
  as are commit messages and the branch name. The origin's visibility
  comes from `gh repo view` and is cached for an hour. A remote `gh`
  cannot answer for counts as possibly public. Places are reported
  without the name; the names appear only in the unscoped CLI
  `attention`, in a `secret` field that `notify-command` never pushes.

**Review round 1** (codex-reviewer, three findings, all fixed):

1. `private-check` opened the database through `openDb`, whose schema
   upgrade writes, so it failed in Codex's sandbox ("attempt to write a
   readonly database"), and every PR-body and push prompt requires it. It
   now runs before `openDb`, through `openDbReadOnly`. Run (by the
   author): under `bwrap --ro-bind / /`, a read-only open read a value
   still in the WAL while a writer held the database. With no `-wal` or
   `-shm` file, it failed with "unable to open database file", and an
   `immutable=1` open read it. The end-to-end test runs `private-check`
   with Callboard's home and database files made read-only (a
   write-opening command fails there), once with a writer holding a WAL
   that alone holds the matching name, and once with no WAL.
2. `rev-list --no-merges` skipped content added in a merge commit. Merges
   are now scanned with `git show --remerge-diff`, which shows only what
   the resolution changed. A unit test builds the reviewer's case: a name
   added only in a merge is found, and a name the base already had is not.
3. A name inside a path appeared in the shown place ("the path
   Zanzibar.md"). Paths, file labels, remotes, and the branch in
   `[private-name]`, the `private` prompt, events, and `private-check`
   output are now redacted to `<private>`.

**Review round 3** (codex-reviewer, one finding, fixed): `git show
--remerge-diff` skips an octopus merge with "diff: warning: Skipping
remerge-diff for octopus merges." and exits 0, so the first-parent
fallback never ran and a name added only in a three-parent merge was
missed. Reproduced by the author with git 2.53. The diff is now chosen by
parent count: `--remerge-diff` for two parents, the first-parent diff for
more. The unit test adds a three-parent merge whose new file holds a name.

**Rebase onto #16 (agent lanes)**, after review converged at round 5 on
`77cb3d8`. Conflicts in `docs/design.html`, `docs/journal/README.md`,
`src/board.ts`, and `src/cli.ts` kept both sides. The new commands are
classed in `LANES` (`src/cli.ts`): `pr --task` is a signal for the
session's own task, like `submit`; `pr seen` and `private-name dismiss`
are developer actions, as `pref set` (and so `privacy.names`) already
was; `private-check` is a read with scope `none` that refuses another
task's `--task` itself, because the gate's scoped reads open the
database to write and would undo the sandbox fix. `test/e2e-lanes.test.ts`
covers each; `test/e2e-followup.test.ts` checks that an agent's own
`attention` and `pref show`, scoped to its client by #16, show the
`[private-name]` item and never the name.

**Rebase onto #17 (the decision dialog)**, after review converged at
round 6 on `6db0f42`. Conflicts in `src/db.ts`, `src/engine.ts`,
`test/fake-agent.ts`, and `docs/journal/README.md` kept both sides. #17
added `ask --kind pr-body --file`, with Callboard's copy of the body and
the console's approve dialog, and put PR-body steps in the author's
briefing and its answer prompt. The two halves are now one flow, each
instruction in one place:

- The convergence prompt asks with `--kind pr-body --file`. The text
  match that recognized the question before #17 is gone, so a PR-body
  question is the one `kind` says.
- The briefing only says that the steps to an open PR arrive as prompts
  after convergence; its own copy of the asking steps is gone.
- `answerPrompt` hands a `pr-body` answer to `prBodyAnswerPrompt`, which
  keeps #17's rules (the copy the answer names is the one to use,
  exactly; any other answer is a comment) and adds the steps: check that
  copy with `private-check`, push, `gh pr create --body-file <copy>`,
  `callboard pr --url`, and the PR number in the journal.
- #17's "grep for the name of any client" became a sentence beside
  `private-check`, so the rule holds before the developer lists any
  names.

`test/e2e-followup.test.ts` now checks that the asked question has kind
`pr-body` and a stored copy, and that the answer opens the PR with that
copy.

**Rebase onto #18 (docs tasks, stage 1).** Conflicts in imports, the
stored-data lists of both design docs, `test/prefs.test.ts`'s key list,
`test/e2e-lanes.test.ts`, and the journal index kept both sides. #18 put a
docs task's "Checked against" line in the author's briefing. A docs
task's author also gets the convergence prompt, and that prompt is
where the PR body is drafted, so the line moved there, with the same
words. #18's tests now check the prompt (`test/docs.test.ts`) and, after
convergence, the author's transcript (`test/e2e-docs.test.ts`).

## Outcome

Shipped on branch `convergence-prompt` (PR #19). A converged pair task's author
is told each next step through the handoff path, once per converged
round: close the journal entry, ask for PR-body approval with
`--kind pr-body`, and after the developer's one answer (from the console's
dialog or `callboard answer`) push, open the PR with the approved copy,
record it with `callboard pr`, and name it in the journal; a later convergence pushes to the open PR.
The watcher polls each recorded PR with `gh`: a merge tells the author to
stop and raises `[merged]`; failing checks prompt a fix once per head; a
conflict after another merge prompts a rebase reviewed with
`git range-diff`; `[pr-closed]` and `[pr-review]` go to the developer
only. `privacy.names` holds every push of a public repository whose
commits, merges included, hold a listed name, and the names appear only
in the developer's unscoped views. Agent review converged at round 5 on
`77cb3d8`, after round 1's three findings and round 3's one were fixed;
the rebase onto #16 goes to the reviewer as a catch-up. The decision
criteria hold on the evidence above, with the fake harness and a fake
`gh`: live GitHub polling and real Claude and Codex sessions were not
exercised.

## Derived Documents

- `docs/design-m1.md` and `docs/design.html`: after convergence, and the
  PR watcher.

## Deferred or Reopen Items

- Watching PRs opened before this change: their authors or the developer
  record each with `callboard pr --task T --url <url>`.

- Switch the PR-body question to `ask --kind pr-body --file` once
  callboard.26 merges (one line in `prBodyQuestion`'s caller).
- Shadow mode (delivery off) records no follow-ups and does not relay
  them.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
