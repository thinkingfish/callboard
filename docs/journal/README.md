# Engineering Journal

One durable, repository-local record per non-trivial effort. Entry frontmatter
is authoritative for lifecycle status.

The entries opened before 2026-11-29 were written on that date, after the
efforts, from Git history, PR bodies, and review threads. Their `opened`
date is the effort's first commit, in the developer's time zone (UTC−8).

| Opened | Effort | Status | Result |
| --- | --- | --- | --- |
| 2026-11-28 | [Callboard M1 core: shadow prediction, launch, delivery, and the shadow test](2026-11-28-m1-core.md) | shipped | Shadow bar passed: 16 of 16 predictions right across two exchanges, one decision pause (#1) |
| 2026-11-28 | [Paseo as Callboard's runtime adapter](2026-11-28-paseo-adapter.md) | no-go | Idempotent send only through the SDK; in-flight turns lost on a daemon restart; no native terminal attach |
| 2026-11-28 | [Hold delivery to a session the developer typed into](2026-11-28-typed-prompt-hold.md) | shipped | `[typed]` hold and `callboard release` (#1) |
| 2026-11-28 | [Report converged tasks and push new attention items](2026-11-28-finished-tasks-and-notify.md) | shipped | Converged-task item, `ack`, and `notify-command` (#2) |
| 2026-11-28 | [Close a task and shut down its sessions](2026-11-28-close-task.md) | shipped | Live closes: Claude and Codex exited on `/exit` in 0.9–1.1 s (#3) |
| 2026-11-29 | [Acknowledge or close several tasks at once](2026-11-29-ack-close-all.md) | shipped | `ack` and `close` on several tasks or `--all` (#4) |
| 2026-11-29 | [Safe schema upgrades when two processes open the database at once](2026-11-29-migration-race.md) | shipped | 160 concurrent `openDb` processes, all succeeded (#5) |
| 2026-11-29 | [Solo tasks, and honest names for converged and finished](2026-11-29-solo-tasks.md) | shipped | `solo` template, `callboard done`, `[converged]` and `[finished]` (#6) |
| 2026-11-29 | [Adopt the engineering journal](2026-11-29-adopt-journal.md) | shipped | Index, entries through #6, and the journal convention in `AGENTS.md` (#8) |
| 2026-11-29 | [Ignore harness-internal prompts in the typed-prompt hold](2026-11-29-typed-hold-internal.md) | shipped | `<task-notification>` and `<agent-message>` prompts never hold (#7) |
| 2026-11-29 | [Resolve a submitted revision in the author's checkout](2026-11-29-submit-resolve.md) | shipped | `submit` resolves `--revision` in the sender's checkout; base commits refused (#9) |
| 2026-11-29 | [No false close-left while a close is running; show each task's template](2026-11-29-close-left-race.md) | shipped | `[close-left]` only after a close finishes; template on the task line (#10) |
| 2026-11-29 | [Developer preferences carried into every briefing](2026-11-29-developer-preferences.md) | shipped | `callboard pref` and a Developer preferences section in every briefing (#11) |
| 2026-11-29 | [A local web console with vim-style panes, attention, and repositories](2026-11-29-web-console.md) | shipped | `callboard console` and `watch --console`: workstreams, attention, and repositories, with the view model in `src/board.ts` (#12) |
| 2026-11-29 | [Solo reports: explicit outcome, labeled evidence, skills used](2026-11-29-solo-report-outcome.md) | shipped | `done --outcome no-go`, `[no-go]`, and the report contract in the worker briefing (#13) |
| 2026-11-29 | [Queued and planned tasks: honest states, --after, and [ready]](2026-11-29-queued-tasks.md) | shipped | `queued` and `planned` states with no hold, `task add --after`, and `[ready]` (#14) |
| 2026-11-29 | [Memory-aware launches, test cleanup, and watcher health](2026-11-29-resource-manager.md) | shipped | Launches wait for memory, per-client limits, `callboard resources` and `cleanup`; tests leave nothing behind, four end-to-end files at once (peak load 7 against 51) (#15) |
| 2026-11-29 | [Agent lanes: a session reads its own client, signals its own task, and takes no developer action](2026-11-29-agent-lanes.md) | shipped | Reads scoped to the session's client, own-task signals, developer actions refused; namespaced lanes proposed (#16) |
| 2026-11-29 | [Read, edit, and approve a PR body in a console dialog](2026-11-29-decision-dialog.md) | shipped | `ask --kind pr-body --file`, the rendered body in attention, and an answer dialog that approves or comments; the pane then shows the author's session (#17) |
| 2026-11-29 | [Docs tasks, stage 1: the docs template and requested docs tasks](2026-11-29-docs-template.md) | shipped | `docs` template (Codex writes, Claude edits), tracked repositories, `[text-only]`, `[skills]`, and `[docs-scope]` checks, and "checked against" revisions (#18) |
| 2026-11-29 | [Tell the author what to do after convergence, through to an open PR, and watch the PR](2026-11-29-convergence-prompt.md) | shipped | Convergence prompts through to an open PR with one developer answer; PR watcher (merged, checks, rebase, review); `privacy.names` holds pushes (#19) |
| 2026-11-29 | [Delegations: attention keeps what you delegated apart from what needs you](2026-11-29-delegation.md) | shipped | `callboard delegate` and `--as`; delegated items listed under Delegated, not counted as yours, until 30 min with no status update (#20) |
| 2026-11-29 | [Close a Claude Code session that asks to confirm /exit](2026-11-29-close-exit-prompt.md) | shipped | `close` presses `1` on Claude Code's exit confirmation and records what it stopped; any other screen is left alone and quoted in `[close-left]`; Codex asks nothing (#23) |
| 2026-11-29 | [Console panes in a grid, folded quiet workstreams, and one URL across restarts](2026-11-29-pane-geometry.md) | shipped | `layoutPanes` grid (on a laptop three panes side by side, six as 3×2, thirteen scrolling, none under 60 characters), quiet workstreams folded, the console URL kept across restarts with a lost-connection banner, and `-` out of an answered question's conversation (#22) |
| 2026-11-29 | [Check the pure core over every short event sequence](2026-11-29-sim-core.md) | open | — |
