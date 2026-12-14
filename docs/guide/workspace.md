---
id: "workspace"
kind: "core"
requires: []
teaches: ["workspace list", "template list", "status", "idea list", "agents", "usage", "pref set"]
for: ["evaluator", "newcomer"]
---

# Decide whether Callboard fits your work

Callboard runs coding agents on your machine in local tmux sessions. A **harness** is the program that runs an agent, such as Claude Code or Codex.

## What it needs and what it costs

- Use Linux with Git, tmux, Node 22.18 or later and npm. Sessions run as your user. Filesystem lanes require bubblewrap.
- Bind your harness logins to the workspace. Callboard uses the account and plan behind each login. Antigravity (agy) can serve only as an advisor. For publication, Callboard uses your GitHub CLI login to push a branch and open a pull request (PR).
- Budget for an author and reviewer per active pair. The advisor is on by default. Its pool targets two Codex sessions on standby (idle and ready for work), up to three advisors in total, plus a separate session that updates shared memory. The docs writer is off by default. After binding a workspace, you can disable its advisor with `callboard pref set --workspace orchard advisor off`.
- Callboard has no license fee (MIT or Apache-2.0). Your provider and plan determine what you pay. Use `callboard usage` for token cost estimates at list prices and `callboard agents` for quota windows where the harness reports them.

## Steps

1. Group repositories and accounts that belong together in a **workspace**. An **initiative** groups tasks under a goal. Each initiative belongs to one workspace. Its tasks inherit that workspace’s profiles and preferences. A launched participant’s Callboard views are scoped to its workspace. For filesystem isolation, read [Lanes](lanes.md).
2. Give one lead agent responsibility for coordinating each workspace. This is the guide’s working arrangement. The built-in lead that will guide setup is still planned. Today you perform the developer steps yourself and grant a coordinating agent specific [delegations](delegation.md).
3. Keep work under discussion in the workspace’s **idea bank**. An idea can become several tasks. You decide when to schedule one. A task uses a template that selects its roles, such as an author and a reviewer. An ordinary new task waits for someone to plan and start it.
4. Follow the turn, even if the terminal looks idle. The author submits a commit, the reviewer returns a signed round and the author answers findings. The **watcher** is the process that coordinates sessions. It reads the Git review thread, records progress and delivery in its local SQLite database, and reports who acts next. An open question calls for your answer. Other tasks can continue.

After you [bind the workspace profiles](accounts.md), inspect these four views with `callboard workspace list`, `callboard idea list --workspace orchard`, `callboard template list` and `callboard status`. The examples use the fictional workspace **orchard**.

Source evidence · [callboard@17ba149:src/cli.ts:85](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L85) · [callboard@17ba149:src/delegate.ts:18](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/delegate.ts#L18) · [callboard@17ba149:src/engine.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/engine.ts#L1) · [callboard@17ba149:src/db.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/db.ts#L1) · [callboard@17ba149:src/core/prefs.ts:70](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prefs.ts#L70) · [callboard@17ba149:src/core/prefs.ts:209](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prefs.ts#L209) · [callboard@17ba149:src/core/prefs.ts:257](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prefs.ts#L257) · [callboard@17ba149:src/publish.ts:287](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/publish.ts#L287) · [callboard@17ba149:src/cli.ts:479](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L479)
