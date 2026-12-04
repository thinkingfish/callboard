---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [96]
beta_skills: [pr-guide]
---

# Call a client a workspace

## Goal

The developer, 2026-12-03: "I would like to consider an alternative name to
the term 'client', since it's a very consultant centric term that doesn't
apply to many developers." Of the lead's candidates (workspace, space,
lane, tenant), the developer chose: "yea workspace is clearly the best
among these." Callboard task `callboard.71`. Lifecycle mode: single-PR.

## Decision Criteria

Written when the work started, from the brief:

1. No command, view, prompt, or message a developer or an agent reads says
   client for a workspace.
2. `--client` and `callboard client …` still work and print the new form
   once per command.
3. Preferences, delegations, and every other value saved under the old
   name keep applying, with nothing to migrate by hand.
4. Session tags, adapter refs, and workspace names do not change.

## Scope

- Every user-facing surface in `src/`: CLI commands, flags, help, and
  errors; preference scopes; the console's text, filters, and API
  parameters; attention and status; prompts to agents (`src/core/`).
- `AGENTS.md`, `README.md`, and the docs that describe current behavior:
  the design note (`docs/design-m1.md`), the design page
  (`docs/design.html`), the requirements, and the demo guide.
- Left as written: journal entries, the kickoff letter, the adapter
  evaluation, the board mock, and the simulator's recorded regressions,
  which are dated history.
- Out of scope: the public site, callboard.cc. It is the developer's
  repository and still says client; it needs the same rename, for the
  developer or the writer to pick up.

## Design and Implementation

- **Text.** A script rewrote "client" to "workspace" in comments, string
  literals, template-literal text, and regular expressions, using the
  TypeScript parser to find them, and skipped SQL strings and code
  identifiers (`a.client`, `client_profile`). Every changed line was then
  read. Three rewrites were wrong and were restored: "the tmux client" in
  `src/adapters/tmux.ts` and in the design note, and "the actual client"
  (an MCP client) in the requirements. Help lines that grew by three
  characters (`[--client C]` → `[--workspace W]`) were realigned.
  `repos.roots ~/workspace`, an example directory, became `~/src`, since
  the word now names something else.
- **Compatibility.** `renamedArgs` in `src/cli.ts` reads `--client`,
  `--client=NAME`, and the `client` command as `--workspace` and
  `workspace` before anything parses them, and prints the new form once
  to standard error. It stops at `--`, which begins the command `lanes run`
  starts. The console's `initiative add` action takes `--client=`, its
  `/api/memory` takes `client=`, and the usage pivot takes `client` as a
  dimension (`dimensionName` in `src/core/usage.ts`), each as the new
  name. The usage export's column is now `workspace`.
- **The database keeps its names.** The `clients` table, the `client`
  columns, and the `client` layer value in `prefs` and `delegations` are
  unchanged. A watcher or console of the earlier version keeps running
  until it is restarted and shares the database, so renamed tables would
  break it, and its `CREATE TABLE IF NOT EXISTS clients` would add an empty
  table. With the names kept, saved values keep applying with no
  migration. `layerName` in `src/core/prefs.ts` shows the stored layer as
  a workspace's. The design note's new section, "Workspaces", records this.
- **Identifiers.** Functions, types, and constants that named a client now
  name a workspace (`workspaceOfTask`, `advisorWorkspace`,
  `WorkspacePaths`, `NO_WORKSPACE_NAMES`, and the rest), and so do the
  CLI's option values (`a.values.workspace`) and the functions that take
  them. A bare `client`, the column and the values read from it, keeps
  its name. TypeScript does not flag a function whose optional `client`
  field the renamed options no longer carry, so each function that takes
  the parsed options whole (`namedTasks`, `filterOf`, `consoleOpts`,
  `ideaWorkspace`, and `scopeOf` in `src/delegate.ts`, which `delegate
  add` passes them by spread) was found by searching for them and changed
  by hand.
- **Tests.** Existing tests use the new forms. `test/cli-workspace.test.ts`
  checks the `--client` and `client` aliases and their one-line note, that
  `renamedArgs` leaves arguments after `--` alone, and that a preference
  and a delegation saved under the `client` layer apply to the workspace
  and read as its own. `test/cli-console.test.ts` checks `client=` on the
  memory API, `--client=` and `--workspace=` given together to the
  console's `initiative add` (refused as given twice), and `client` as a
  usage dimension; `test/console-page.test.ts` checks `client` in
  `:usage`, filter values kept as typed, and a new-task draft saved
  before the rename.
- **Review.** Round 1 found four problems, fixed in `605414b`: the
  console's `initiative add` took both spellings at once; `client` did
  not work as a usage dimension in the console's API columns or in
  `:usage`; a new-task draft saved before the rename lost its workspace;
  and the rename had turned the requirements' client-library retry
  example into a workspace. Round 3 found that `:usage` aliased filter
  values as well as dimension names, so a workspace named `client` could
  not be filtered; `d93bee1` aliases names only.

## Outcome

Shipped on branch `client-to-workspace`, which merges it, in PR #96, at
commit `d93bee1` (review converged at round 5). The full `npm run check`
passed on a clean tree of that commit, run by the reviewer and recorded
through `callboard check`: 65 unit, 16 CLI, and 36 end-to-end files, and
the leftovers check.

PR #96 then conflicted with main, where the test queue view (#84), the
quick check's CPU gate (#97), and the docs-request walkthrough (#94) had
merged, and main was merged into the branch (`5678c27`). The merge
carried the rename into what they added: `callboard tests --client`
became `--workspace`, and the queue's text in the CLI, the console, the
tests, and the design note, and the walkthrough's commands in
`docs/demo-m1.md`, say workspace. Review round 9 found that each run in
`callboard tests --json` still named its workspace `client`; it is now
`workspace`, as in the usage export (`test/cli-workspace.test.ts`).
`npm run check:quick` passed on the first merge, `5678c27`, with
`test/e2e-console.test.ts`, `test/e2e-lanes.test.ts`,
`test/e2e-delegation.test.ts`, `test/e2e-agents.test.ts`, and
`test/e2e-writer.test.ts`. A second merge of main (`1f3a98c`) brought in
#95, which changed the Ideas tab's help text; that text and its test keep
saying workspace. The quick check passed with `test/e2e-console.test.ts`
on `5c4833a`, the next commit, which changed only this entry.

Against the criteria:

1. Met, by reading: every changed line was read, and the surfaces in
   Scope say workspace. No automated check proves that nothing still
   says client; the remaining uses are the database's names, the code's
   bare `client`, and the other meanings of client restored above.
2. Met: `test/cli-workspace.test.ts` checks both aliases and that the
   note prints once.
3. Met: a preference and a delegation saved under the `client` layer
   apply and read as the workspace's (`test/cli-workspace.test.ts`), and
   every other value saved in the database is in a table and column the
   change did not rename. The one value saved outside it, the workspace a
   new-task draft chose for a new initiative, is kept in the browser's
   `localStorage` under `newClient`; the console page still reads that
   field when no `newWorkspace` is saved (`openNewTask` in
   `src/console.html`, `test/console-page.test.ts`).
4. Met: the change touches no session tag, adapter ref, or stored
   workspace name.

Not tested: a watcher or console from before the upgrade running
against this version's database. That it keeps working rests on the
unchanged schema.

## Deferred or Reopen Items

- callboard.cc says client; the developer's repository, not changed here.
- Remove the `--client`, `client`, `client=`, and usage-dimension aliases
  once nothing calls them.

## Skill Feedback

### pr-guide (beta)

- **Friction**: asked to draft the PR body. The skill sets no word count,
  but the developer asks for bodies under about 400 words. The body ran to
  441 words, with the advisor's suggested opening (an old and a new
  command) and a section for the export column scripts read; the
  developer approved it unchanged.

## Appendix: Skills Invoked

The session's context was compacted once; this roster lists the skills
its record shows.

- `engineering-journal` — this entry.
- `review-exchange` — the author's rounds on the review thread.
- `pr-guide` (beta) — the body of PR #96.
