---
status: shipped
opened: 2026-11-30
updated: 2026-11-30
prs: [32]
---

# Start and queue new tasks from the console's repositories view

## Goal

Let the developer start new work from the console's repositories view, and
make task creation easier from the CLI. This is Callboard task
`callboard.21`, requested by the developer on 2026-11-29: "Repositories
view would be a reasonable place to launch new sessions from. Right now
there's no such capabilities." Starting work took three CLI commands
(`task add`, `plan`, `start`) plus a brief file, and a queued task's brief
could be changed only with SQL (done once on 2026-11-29).

The brief grew seven more parts on 2026-11-29 and 2026-11-30, worked in
this order: the delegated tab next to attention; the new-task form and
brief editor; titles as taglines; no profile in workstream summaries;
quiet repositories and a search bar; `--repo` defaulting to the
initiative's repository; `--branch` optional; naming a missing initiative,
and `initiative list`.

Mode: single-PR. The entry opens and closes in the implementation PR.

## Decision Criteria

From the task brief, written before the work. The change ships when:

- from the repositories view, the developer can start a pair task in a
  repository with a brief written in the console, without touching the
  CLI; queue another behind it; and edit the queued one's brief;
- the views read 1 workstreams, 2 attention, 3 delegated, 4 repositories,
  5 shadow, and no text names a view by a stale number;
- `task title` and `task brief` exist; `task brief` is refused once a
  session has started; each change is an event keeping the old text;
- `status` and the console's workstream panes no longer show a
  participant's profile; `plan` still does;
- quiet repositories fold into one pane, and `/` searches every known
  repository and those under `repos.roots`, never another client's under
  `--client`;
- `task add` without `--repo` uses the initiative's repository; without
  `--branch` it names a new branch that exists neither locally nor on
  origin; a missing initiative is named, with the active ones;
- `npm run check` passes.

## Scope

In: `src/console.html`, `src/console.ts`, `src/board.ts`, `src/cli.ts`,
`src/view.ts`, a new `src/tasks.ts` and `src/core/views.ts`, tests,
`docs/design-m1.md`, `docs/design.html`.

Out: the PR-body editor of the change-brief task (it reuses this editor
later); the agents tab (callboard.22).

## Evidence

- `src/console.html` numbered its views from a `VIEWS` list in the page,
  and four texts named a number directly (`:2`, `:4`, `:5`), as did the
  CLI's usage (`shadow review`: "The console's shadow view (:4)").
- `task add` folded a missing initiative into its usage line
  (`!q.initiative(db, ini)` in the usage check); so did `delivery`,
  `start`, `cap`, `assign`, `verdict`, `pr seen`, `private-name dismiss`,
  and `shadow prompt|relayed` for a missing task.
- Task IDs were `COUNT(*) + 1` of the initiative's tasks
  (`src/cli.ts`, `src/derive.ts`), which a removed task would make collide.
- `prepareWorktree` (`src/launch.ts`) continues a branch only when it
  exists locally; one only on origin gets a new local branch from the base.

## Design and Implementation

**Views (part 1, `5ef6f4c`).** `CONSOLE_VIEWS` in `src/core/views.ts` is the
one order. The server puts it into the page beside `layoutPanes`; the page
builds its tabs from it and fills the help's numbers; text in the page and
the CLI's usage names a view with `viewKey`.

**CLI.** `src/tasks.ts` holds what `task add` defaults to and the edits of a
task that has not started: `nextTaskId` (one more than any ID the
initiative has used, including in the event log, so a discarded ID is never
reused; `derive` uses it too); `branchFor`/`freeBranch` (a slug of the
title's first three words, or the task ID, with `-2`, `-3`... when it
exists locally or on origin); `branchUse` (local refs, origin's fetched
refs, and `git ls-remote` with prompts disabled, plus a non-blocking
variant for the console); `setBrief`, `setTitle`, `discardTask`, and
`startedReason` (a launch, an `assign`ed session, a submission, or a
report). `task brief`, `task title`, `task discard`, and `initiative list`
are new; a missing initiative or task is named instead of folded into the
usage line, in `task add`, `delivery`, `initiative`'s subcommands, `start`,
`cap`, `assign`, `verdict`, `pr seen`, `private-name dismiss`, and `shadow
prompt|relayed`. `plan` prints whether the branch is new, continued, or on
origin only.

Decisions made here, beyond the brief:

- `task add` without `--repo` refuses when the initiative has several
  repositories, naming them, rather than pick one. The brief says to
  refuse "only when the initiative has none"; picking among several would
  put a task in the wrong repository without a word.
- `task discard` deletes the task's rows rather than closing it as
  abandoned, as the brief's "remove the task" says; the event log keeps
  its history, and IDs are not reused. It refuses a derived task, one a
  task was derived from, and one another task waits for.
- The plan's branch line tells the truth about a branch only on origin:
  `prepareWorktree` would start a new local branch from the base, so the
  line says so and how to fetch origin's first.
- The new-task form is a dialog over the repositories view, not a form
  drawn inside the repository's pane: panes are redrawn on every board
  push, which would drop focus and input, while the dialog already holds
  the answer form's editors through pushes.
- For a repository no initiative uses (a search result), the form offers
  every active initiative in view, since none "already uses" it.

**Console.** `src/console.html` gains `Drafts` (localStorage with an
in-page fallback), an `Editor` that keeps its own draft under a key, a
generic dialog (`showDialog`; each dialog brings its own keys), the
new-task form, the brief and title dialogs, `:new`, `:brief`, `:title`,
`:start`, `:rescan`, the repository search (`/`, `space`, `n`), and quiet
repositories folded with the workstreams' fold code (`FOLDS`). The server
(`src/console.ts`) gains the actions `task` (`add`, `brief`, `title`,
`discard`), `plan`, `initiative add`, and plain `start <task>`, each
running the CLI; flags arrive as `--name=value` from a fixed list, a
brief on stdin; every repository an action names is checked against
`--client` like its target. `GET /api/branch` names and checks a branch;
`GET /api/repos` searches (`src/reposearch.ts`), with the roots from the
new `repos.roots` preference. The board (`src/board.ts`) carries the
templates, the clients in view with their profile bindings, each
repository's default branch and quiet flag, and a task's own title and
its brief while it can change.

**Profiles.** `sessionLine` (`src/view.ts`), shared by `status` and the
console, drops the profile; the console's session pane title shows the
harness and state.

**Review round 1** (codex-reviewer, findings, on `f38da94`):

1. *P1, fixed.* The console's repository check looked up the path as
   given, while `task add` and `--track` record the repository's root,
   so a subdirectory or a linked worktree of another client's repository
   passed `--client` and the task was added there. `checkRepo` now checks
   the root (`repoRoot`) as well as the path; the scope test covers a
   subdirectory and a linked worktree for `--repo`, `--track`, and
   `/api/branch`.
2. *P2, fixed.* The free-branch check read git refs only, but a queued
   task holds its branch in the tasks table before git has it, so a
   second task titled alike failed on `UNIQUE (repo, branch)`.
   `branchTask` now counts any task's branch, open or closed, in
   `freeBranch`, its async form, and `/api/branch` ("already exists as
   demo.6's branch"); a named `--branch` another task has is refused
   naming the task instead of the database error.

**Review round 3** (codex-reviewer, findings, on `5b98a49`): both round-1
fixes confirmed.

1. *P2, fixed.* `task add` through the console with no `--repo` skipped
   the repository check, so the CLI's default could pick a repository
   another client's initiative also uses. The action now names the
   initiative whose repository the CLI will default to, and the server
   checks that repository as it checks a named one; the scope test
   asserts the same 404 for both.

## Outcome

Shipped on branch `console-launch`, which merges it. Agent review
converged at round 5 on `6da3d03` (codex-reviewer, no findings), after
three findings across rounds 1 and 3, all fixed (above). The reviewer
checked by typechecking, reading the diff, and its own CLI and HTTP
reproductions of each finding, which pass on `6da3d03`; its requested
test runs did not get the shared test slot, so it claims no suite pass
of its own.

Against the criteria, on `6da3d03`:

- The done-when flow runs through the console's actions in
  `test/e2e-console.test.ts` ("from the repositories view: …"): a pair
  task added, planned, and started; another queued behind it; the queued
  one's brief edited, and the started one's refused. The page's side of
  it (the form, its validation of a missing brief and a branch that
  exists, plan, Start now, Queue, Discard, drafts) is in
  `test/console-page.test.ts`. Both run the page's script in a VM, not a
  real browser; the form has not been used in one yet.
- Views reordered and named through `viewKey` (page tests).
- `task brief`, `task title`, `task discard`, the `--repo` and `--branch`
  defaults, missing IDs named, and `initiative list` with its lane scope:
  `test/e2e-task-create.test.ts` and `test/e2e-lanes.test.ts`.
- No profile in `status` or the console's session panes: the same tests.
- Quiet repositories and search, including `--client` leaving out another
  client's repositories, initiatives, and clients: page tests and
  `test/e2e-console.test.ts` ("with --client, the new-task form …").
- `npm run check` passed on the first revision, `f38da94` (measured
  2026-11-30, load average about 22 on 16 cores): typecheck clean, 236
  unit tests and 106 end-to-end tests passed, and the run left nothing
  behind. It passed the same way on `5b98a49` and on `6da3d03`, the
  revision that converged (the fixes added assertions to existing tests,
  so the counts are unchanged).

## Derived Documents

- `docs/design-m1.md`: the views' order; "Adding tasks, from the CLI and
  the console"; the console's actions and repositories view; preferences
  (`repos.roots`); stored data.
- `docs/design.html`: the console's views, "Adding a task", and the
  console's form, search, and folds.
- `AGENTS.md`: the new modules in Layout.

## Deferred or Reopen Items

- Neither the developer nor a reviewer has used the new-task form, the
  search, or the brief editor in a real browser; the page tests run its
  script in a VM with a DOM stand-in. Layout, focus, and keyboard
  behavior in Chrome or Firefox are unverified until someone does.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
