---
status: open
opened: 2026-12-04
updated: 2026-12-04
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
  memory API.

## Outcome

Open: under review.

## Deferred or Reopen Items

- callboard.cc says client; the developer's repository, not changed here.
- Remove the `--client`, `client`, `client=`, and usage-dimension aliases
  once nothing calls them.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
