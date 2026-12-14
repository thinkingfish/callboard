---
id: "advisor"
kind: "extension"
requires: ["first-pair"]
teaches: ["pref set", "briefing show", "briefing skip", "advisor consult", "advisor consults", "advisor status", "advisor memory", "advisor briefings"]
for: ["operator", "lead"]
---

# Read a briefing and correct an advisor

## Steps

1. Read `callboard advisor status --workspace orchard`. The advisor briefs you after a pair converges. The default is on. Inspect `callboard pref show --workspace orchard` for the pool limit, standby target, harness and default briefing depth. If the briefing would hold up a release, `callboard briefing skip harvest.1` lets the author draft the PR body.
2. While the task is open, read `callboard briefing show harvest.1`. Ask about its evidence with `callboard advisor consult briefing:harvest.1 "What would change for a first-time installer?"`. Read `callboard advisor consults briefing:harvest.1` for the answer. A follow-up goes to the advisor serving that case when available. A fresh case can take an idle standby or require a launch.
3. To correct what advisors remember, tell the serving advisor the exact correction. Look for its P number in `callboard advisor status --workspace orchard`. The memory-maker settles proposals. Run `callboard advisor memory --workspace orchard --log` and look for the applied N number, the proposal and your quoted words, or a decline reason. A waiting P number still needs the memory-maker. Check its session and any hold in Agents. A standby loads updated notes with its next case.
4. Read `callboard advisor briefings --workspace orchard` for the actual depth and docs disposition. If the advisor supplied a docs note, ordinary close proposes a docs idea. Read the briefing before closing the task.

### Choosing Antigravity for the advisor

Use agy only if the workspace may share the desktop user’s single agy account. Sign in on that desktop. Run `callboard pref set --workspace orchard advisor.harness agy` and inspect `callboard lanes show orchard`. Each advisor starts on demand in a read-only workspace lane with agy’s permission checks off. Its keyring proxy exposes the unlocked secret service, including secrets other than agy’s login. There is no standby on agy.

After the first consult, find the launch and handoff in advisor status and the task log. Find the consult in `callboard handoff list` and read its receipt with `callboard handoff show H1` using the printed ID. Confirm the return to idle in Agents, then ask another question on the same item and match the serving launch. If the preview names a missing proxy or stale bus, install the named prerequisite or start the watcher with the desktop session bus. To switch back, set `advisor.harness codex`.

A task with a skill disabled before launch can show a refusal naming that skill on agy. Choose Claude or Codex to retain the skill restriction. A disabled Claude plugin needs Claude. With neither switch set, normal agy launch prerequisites apply.

Source evidence · [callboard@17ba149:src/cli.ts:295](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L295) · [callboard@17ba149:src/adapters/harness.ts:26](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/adapters/harness.ts#L26) · [callboard@17ba149:src/lanes.ts:885](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L885)
