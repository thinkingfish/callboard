---
id: "advisor"
kind: "extension"
requires: ["attention"]
teaches: ["pref set", "briefing show", "briefing skip", "advisor consult", "advisor consults", "advisor status", "advisor memory", "advisor briefings", "digest show", "pref show", "handoff list", "handoff show", "advisor restart", "advisor reply", "advisor item", "lanes show", "release", "idea list", "idea add"]
for: ["operator"]
---

# Read a briefing and correct an advisor

## Steps

1. Read `callboard advisor status --workspace orchard`. The advisor briefs you after a pair converges. The default is on. If you turned it off for your first pair, run `callboard pref set --workspace orchard advisor on` before asking a question. Inspect `callboard pref show --workspace orchard` for the pool limit, standby target, harness and default briefing depth.

   Set the starting depth with `callboard pref set --workspace orchard briefing.depth short`. You can also choose `normal` (the default) or `deep`. For one initiative use `--initiative harvest` in place of `--workspace orchard`. The advisor adjusts each briefing to what you already know.

   If the briefing would hold up a release, `callboard briefing skip harvest.1` lets the author draft the PR body.
2. If you have no open task with a briefing, skip to step 3. **As a delegate**, check **On PR** with `callboard advisor briefings --workspace orchard` (step 6). Running `briefing show` outside a Callboard session counts as the developer’s read, even when a delegate runs it.

   **As developer**, read `callboard briefing show harvest.1`. Callboard can post the briefing as a comment on the PR it opens. It omits the advisor’s input for the PR body and applies the same private-name check as for the body.

   Suppose rounds 1 and 2 both converge before you approve the PR body. Callboard selects the latest round’s briefing at approval. Here that means round 2. If the advisor failed to write it or you skipped it, Callboard posts neither round’s briefing. Earlier unposted briefings stay local. Later convergence alone doesn’t replace the approved briefing. A new body approval can select a later briefing.

   Two exceptions concern work from before your installation was upgraded to post briefing comments. Briefings written under the old instructions were for you alone and stay local. So do all briefings for a PR whose first body approval came before that upgrade. Use `briefing show` to check [posting and retries](publication.md).

   Reading is optional. The [digest](attention.md) can summarize a later briefing while linking to the earlier comment (`callboard digest show`). Ask about its evidence with `callboard advisor consult briefing:harvest.1 "What would change for a first-time installer?"`. Read `callboard advisor consults briefing:harvest.1` for the answer. The item and the work to answer you form a case. A standby is a session already running without a case. A follow-up goes to the advisor serving that case when available. A fresh case can take an idle standby or require a launch.
3. To correct what advisors remember when no advisor serves your item, first ask about an idea. Choose one from `callboard idea list --workspace orchard` or add one with `callboard idea add "Improve the setup guide" --workspace orchard`. Run `callboard advisor consult idea:I1 "What do you know about how I like setup guides written?"` with its actual ID. The watcher can start a session even when there is no standby.
4. Wait for `callboard advisor status --workspace orchard` to show an advisor serving your item. Use the **attach:** command on that line and type the exact correction. When finished, run `callboard release advisor-orchard.advisor`, substituting the participant ID on that line.
5. Look for the advisor’s proposal (for example, P7) in advisor status. The memory-maker settles proposals. Run `callboard advisor memory --workspace orchard --log` and look for the resulting memory note (for example, N4), the proposal and your quoted words, or a decline reason. A waiting P number still needs the memory-maker. Check its session and any hold in Agents. A standby loads updated notes with its next case.
6. Read `callboard advisor briefings --workspace orchard` for the actual depth and docs disposition. If the advisor supplied a docs note, ordinary close proposes a docs idea. **Opened** counts opening the briefing here (`briefing show`, the console's briefing pane or its PR-body dialog), **Digest** says whether a digest carrying it was read, and **On PR** tracks publication. Callboard cannot see who reads the comment on the PR.

   | On PR | Meaning |
   | --- | --- |
   | posted | The comment is on the PR. |
   | kept here | The approval didn’t select this round, the briefing was developer-only, or the PR’s first body approval predates the upgrade (step 2). |
   | not posted | Posting is pending or blocked. |
   | `-` | Callboard didn’t open a PR for this task. |

### Choosing Antigravity for the advisor

Use agy only if the workspace may share the desktop user’s single agy account. Sign in on that desktop. Run `callboard pref set --workspace orchard advisor.harness agy` and inspect `callboard lanes show orchard`. Each advisor starts on demand in a read-only workspace lane with agy’s permission checks off. Its keyring proxy exposes the unlocked secret service, including secrets other than agy’s login. There is no standby on agy.

After the first consult, find the launch and handoff in advisor status and the task log. Find the consult in `callboard handoff list` and read its receipt with `callboard handoff show H1` using the printed ID. Confirm the return to idle in Agents, then ask another question on the same item and match the serving launch. If the preview names a missing proxy or stale bus, install the named prerequisite or start the watcher with the desktop session bus. To switch back, set `advisor.harness codex`.

Skill and plugin settings on the task being briefed do not carry over to the advisor. Check the advisor’s own task, such as `advisor-orchard` for the first slot. If it has a skill or plugin disabled, agy refuses to start and names the restriction. For a disabled skill, use Claude or Codex. For a disabled plugin, use Claude.

### Advisors in a lane

With [lanes](lanes.md) on, the pool keeps no standby. Idle standby sessions end when safe, so one you typed into can remain. A new briefing starts a fresh session with access to that task’s checkout. Allow time for launch. A follow-up can go to the session already serving the item.

If you are the advisor, read the item file your prompt names. If lanes were turned off after launch, the prompt can instead name a `callboard advisor item` command that the existing lane still blocks. If a read is blocked, describe what you lack in the answer file and send it with `callboard advisor reply C4 --file PATH`. Substitute the consult number and path from the prompt.

As developer, use `callboard advisor restart --workspace orchard` if you need fresh sessions. This ends the entire pool and its memory-maker and restarts briefings in progress. Ask again if your consult already has a reply.

Source evidence · [callboard@17ba149:src/advisor.ts:1081](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L1081) · [callboard@17ba149:src/cli.ts:297](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/cli.ts#L297) · [callboard@17ba149:src/adapters/harness.ts:27](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/adapters/harness.ts#L27) · [callboard@17ba149:src/lanes.ts:885](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/lanes.ts#L885) · [callboard@17ba149:src/advisor.ts:193](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L193) · [callboard@17ba149:src/advisor.ts:958](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L958) · [callboard@17ba149:src/launch.ts:682](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/launch.ts#L682) · [callboard@17ba149:src/core/switches.ts:107](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/switches.ts#L107) · [callboard@17ba149:src/advisor.ts:2141](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L2141) · [callboard@17ba149:src/advisor.ts:1898](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L1898) · [callboard@17ba149:src/advisor.ts:2522](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/advisor.ts#L2522) · [callboard@17ba149:src/core/prefs.ts:55](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prefs.ts#L55) · [callboard@17ba149:src/core/prefs.ts:282](https://github.com/thinkingfish/callboard/blob/17ba149da2af7654128ab567c2d8280380f69978/src/core/prefs.ts#L282) · [callboard@0c4e016:src/briefingpost.ts:39](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L39) · [callboard@0c4e016:src/briefingpost.ts:74](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/briefingpost.ts#L74) · [callboard@0c4e016:src/advisor.ts:2221](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/advisor.ts#L2221) · [callboard@0c4e016:test/cli-publish-briefing.test.ts:190](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/test/cli-publish-briefing.test.ts#L190) · [callboard@0c4e016:src/digest.ts:76](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/digest.ts#L76) · [callboard@0c4e016:src/cli.ts:3655](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/cli.ts#L3655) · [callboard@0c4e016:src/advisor.ts:2210](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/advisor.ts#L2210) · [callboard@0c4e016:src/db.ts:1412](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/db.ts#L1412) · [callboard@0c4e016:src/db.ts:1439](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/db.ts#L1439) · [callboard@0c4e016:src/advisor.ts:788](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/advisor.ts#L788) · [callboard@0c4e016:src/advisor.ts:2048](https://github.com/thinkingfish/callboard/blob/0c4e01613a9b7a7fbd4a865642cce3db67bd3816/src/advisor.ts#L2048)
