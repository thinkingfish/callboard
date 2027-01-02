# Callboard user guide

Callboard runs local coding agents and keeps track of whose turn it is. Start with the route that matches what you want to do.

| Goal | Read in order |
| --- | --- |
| Evaluate Callboard for your own work | [Decide whether Callboard fits your work](workspace.md) |
| Isolate workspaces before starting sessions | [Sign in and bind workspace profiles](accounts.md), [Inspect a workspace filesystem lane](lanes.md) |
| Run a first task | [Decide whether Callboard fits your work](workspace.md), [Install the local coordinator](install.md), [Sign in and bind workspace profiles](accounts.md), then [Run a first pair task through merge](first-pair.md) |
| Decide what work to schedule | [Turn an idea into scheduled work](ideas.md), [Save roles in a template](templates.md), [Run a chore with one worker](solo.md), [Run a report on a schedule](schedules.md) |
| Track cost and quotas | [Read usage, quotas and skill comparisons](usage.md) |
| Manage session logs and diagnose cleanup | [Set retention and preview cleanup](usage.md#manage-session-logs) |
| Free disk space used by an ended session’s temp files | [Find the participant who can act](attention.md), under **[cleanup] for an ended session** |
| Share coordination or add a service | [Grant specific actions to a lead](delegation.md), [Resume a lead’s work and audit instructions](delegate-handoff.md), [Read a briefing and correct an advisor](advisor.md), [Follow a docs request from writer to editor](writer.md) |
| Follow an active task | [Read a review round and its verdict](review.md), [Find the participant who can act](attention.md) |
| Tell which workspace a console is for | [Tell workspaces apart](accounts.md#tell-workspaces-apart) |
| Decide what to do with a session left after close | [Resolve a PR alert or a task left after merge](publication.md#steps), step 12 |
| Find out why a task you told Callboard to close is still open | [Resolve a PR alert or a task left after merge](publication.md#steps), step 11 |
| Reopen a closed task | [Find the participant who can act](attention.md#steps), step 8 |
| Find out why a PR body still waits for approval | [Inspect the current question](publication.md#steps) (steps 1 and 3) |
| Recover a stalled push or PR update | Find the alert under **Something looks wrong** in [Attention](attention.md). [GitHub is unreachable](publication.md#github-is-unreachable), [a write may still be running](publication.md#a-write-may-still-be-running), [a push would replace history (`does not descend from`)](publication.md#a-push-would-replace-history), [ordinary failure](publication.md#ordinary-failure) |
| Find out whether GitHub received a request | Lost reply to [PR creation](publication.md#lost-reply-to-pr-creation), [a PR edit](publication.md#lost-reply-to-a-pr-edit) or [marking a PR ready](publication.md#lost-reply-to-marking-a-pr-ready) |
| Diagnose stalled CI, or read the **Check** line to verify a pass before merging | [Read the CI alert](checks.md#when-ci-holds-up-a-task), [check approval, the live PR and its target](checks.md#steps) (steps 4–7) |
| Diagnose a wait | [Diagnose a waiting session or watcher](waiting.md), [Decide whether a passing check covers this PR](checks.md), [Resolve a PR alert or a task left after merge](publication.md), [Advisor startup](advisor.md#advisor-startup), [Why a scheduled merge waits](schedules.md#why-a-scheduled-merge-waits) |
| Recover after tmux stops answering | [Check the session list](attention.md#check-the-tmux-session-list), [delayed launches](waiting.md#steps) (step 4), [sends](attention.md#steps), [parks](waiting.md#steps) (step 5), [closes](publication.md#steps) (step 12), [`say`](delegation.md#release-your-own-prompt), [advisors](advisor.md#restart-or-recover-an-advisor), [schedules](schedules.md#check-the-watcher) |
| Choose, run or stop Callboard’s tests, or reproduce a simulator failure | [Commands](../../AGENTS.md#commands) and [simulator options](../agents/tests.md#the-simulator), [Waiting, step 5](waiting.md#steps) to stop a run and [step 11](waiting.md#only-for-tasks-on-callboard-itself) to read a failure |
| Interpret a cleanup warning, a leaked child, a Callboard test run that won’t end or what a failed one left behind | [Diagnose a waiting session or watcher](waiting.md#only-for-tasks-on-callboard-itself), step 11 |
| Trace a refused connection or a midnight failure in Callboard’s tests | [Diagnose a waiting session or watcher](waiting.md#only-for-tasks-on-callboard-itself), steps 12–13 |

## Selecting modules for a tutorial

Each module has a stable `id`. Its `kind` is `core` (shared concepts and setup), `account` (logins and profiles), `workflow` (running a task), `extension` (adding to a setup) or `troubleshooting` (diagnosing a problem). The `teaches` list names commands and delegation kinds. The `for` list names the readers the module serves. An `evaluator` is deciding whether Callboard fits, a `newcomer` is setting up and an `operator` is extending or troubleshooting a setup.

To build a tutorial, choose a route above or select modules whose `for` includes the reader and whose subject matches the goal. Add each module’s `requires` recursively, regardless of the prerequisites’ `for` values. Put prerequisites first. When isolation is a goal, include `lanes` after `accounts` and before `first-pair`. For modules that can come in either order, follow the table from top to bottom and left to right.

Present each module once. Start with the text before **Steps**, follow the steps in order, then cover the sections that apply to the reader’s situation. Skip steps the reader has completed. Links in the text offer further reading. Only `requires` adds prerequisites.

Commands assume a developer shell unless a step names the author, reviewer, worker or delegate. Replace example IDs such as `harvest.1`, `Q2` and `I1` with the ones your commands print.
