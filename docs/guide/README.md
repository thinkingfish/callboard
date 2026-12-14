# Callboard user guide

Callboard runs local coding agents and keeps track of whose turn it is. Start with the route that matches what you want to do.

| Goal | Read in order |
| --- | --- |
| Decide whether it fits your team and accounts | [Decide whether Callboard fits your work](workspace.md) |
| Run a first task | [Workspace](workspace.md), [Install](install.md), [sign in and bind accounts](accounts.md), then [take a pair from add to merge](first-pair.md) |
| Decide what work to schedule | [Idea bank](ideas.md), [templates](templates.md), [solo chores](solo.md), [recurring work](schedules.md) |
| Share coordination or add a service | [Usage and quotas](usage.md), [Delegation](delegation.md), [advisor](advisor.md), [docs tasks and writer](writer.md), [workspace lanes](lanes.md) |
| Follow an active task | [Review rounds](review.md), [Attention and the console](attention.md) |
| Diagnose a wait | [Sessions, checks and watcher locks](waiting.md), [check coverage before merge](checks.md), [Resolve a PR alert or a task left after merge](publication.md) |

## Selecting modules for a tutorial

Each module has a stable `id`. Its `kind` is `core` (shared concepts and setup), `account` (logins and profiles), `workflow` (running a task), `extension` (adding to a setup) or `troubleshooting` (diagnosing a problem). The `teaches` list names commands and delegation kinds. The `for` list names the readers the module serves. An `evaluator` is deciding whether Callboard fits, a `newcomer` is setting up and an `operator` is extending or troubleshooting a setup.

To build a tutorial, select modules by reader and goal. Follow each `requires` list recursively and put prerequisites first. Include each module once. Follow **Steps** in order, skipping work the reader has done. Other text is reference material. Links in the text offer further reading.

Commands assume a developer shell unless a step names the author, reviewer, worker or delegate. Replace example IDs such as `harvest.1`, `Q2` and `I1` with the ones your commands print.
