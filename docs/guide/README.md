# Callboard user guide

Callboard runs local coding agents and keeps track of whose turn it is. Start with the route that matches what you want to do.

| Goal | Read in order |
| --- | --- |
| Decide whether it fits your team and accounts | [How the workspace works](workspace.md), then [usage and quotas](usage.md) for costs |
| Run a first task | [Install](install.md), [sign in and bind accounts](accounts.md), then [take a pair from add to merge](first-pair.md) |
| Decide what work to schedule | [Idea bank](ideas.md), [templates](templates.md), [solo chores](solo.md), [recurring work](schedules.md) |
| Share coordination or add a service | [Delegation](delegation.md), [advisor](advisor.md), [docs tasks and writer](writer.md), [workspace lanes](lanes.md) |
| Follow an active task | [Review rounds](review.md), [Attention and the console](attention.md) |
| Diagnose a wait | [Sessions, checks and watcher locks](waiting.md), [check coverage before merge](checks.md), [PR alerts and cleanup after merge](publication.md) |

## Selecting modules for a tutorial

Each file has a stable `id`, one `kind`, and a `requires` list of module IDs. Start with the reader’s goal, include each prerequisite before the module that names it, and skip steps the reader has completed. The `teaches` list identifies commands or delegation kinds. The `for` values are `evaluator` (deciding fit), `newcomer` (first workspace), `operator` (extending or troubleshooting), and `lead` (selecting a tutorial). Use each module’s **Steps** in order.

Commands assume a developer shell unless a step names the author, reviewer, worker or delegate. Replace example IDs such as `harvest.1`, `Q2` and `I1` with the ones your commands print.
