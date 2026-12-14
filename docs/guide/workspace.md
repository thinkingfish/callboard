---
id: "workspace"
kind: "core"
requires: []
teaches: ["workspace list", "template list", "status", "idea list"]
for: ["evaluator", "newcomer", "lead"]
---

# Decide whether Callboard fits your work

Callboard runs coding agents on your machine in local tmux sessions. You supply a Git checkout, harness logins and machine capacity. Each active agent uses its harness account. The usage view estimates token cost at model prices. Your provider determines what you pay.

## Steps

1. Group repositories and accounts that belong together in a **workspace**. Each initiative belongs to one workspace. Its tasks inherit that workspace’s profiles and preferences. A launched participant’s Callboard views are scoped to its workspace. For filesystem isolation, read [Lanes](lanes.md).
2. Give one lead agent responsibility for coordinating each workspace. This is the guide’s working arrangement. The built-in lead that will guide setup is still planned. Today you perform the developer steps yourself and grant a coordinating agent specific [delegations](delegation.md).
3. Keep work under discussion in the workspace’s **idea bank**. An idea can become several tasks. You decide when to schedule one. A task uses a template that selects its roles, such as an author and a reviewer. An ordinary new task waits for someone to plan and start it.
4. Follow the turn, even if the terminal looks idle. The author submits a commit, the reviewer returns a signed round and the author answers findings. The watcher reads the Git review thread, records progress and delivery in its local SQLite database, and reports who acts next. An open question calls for your answer. Other tasks can continue.

After installation, inspect these four views with `callboard workspace list`, `callboard idea list --workspace orchard`, `callboard template list` and `callboard status`. The examples use the fictional workspace **orchard**.

Source evidence · [callboard@17ba149:src/cli.ts:85](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L85) · [callboard@17ba149:src/delegate.ts:18](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/delegate.ts#L18) · [callboard@17ba149:src/engine.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/engine.ts#L1) · [callboard@17ba149:src/db.ts:1](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/db.ts#L1)
