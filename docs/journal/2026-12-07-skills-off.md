---
status: shipped
opened: 2026-12-07
updated: 2026-12-07
prs: [122]
beta_skills: [pr-guide]
---

# Turn skills and plugins off for one task's sessions

A task can now start its sessions with chosen skills or Claude Code
plugins turned off (`task add --skills-off <skill>... --plugins-off
<name@marketplace>...`, or `task skills-off`/`task plugins-off` before a
session starts), so one task can run with a skill on and a twin task
without it. Callboard task `callboard.142`, the developer's idea I206.
Single-PR lifecycle on the branch `skills-off`.

## Goal

The A/B run of 2026-12-06 compared bug fixes whose brief named
superpowers:test-driven-development against ones whose brief did not. Two
of the four control arms invoked TDD on their own, so leaving a skill out
of the brief does not keep it out of the session. The next test, of
superpowers:systematic-debugging, needs a switch that keeps the skill out
of one arm's sessions and touches no other task, and no settings file of
the developer's.

Goal: a task-level switch, set before the task starts, that every launch
of the task's sessions carries; nothing broader than switching off.

## Decision Criteria

Written after the brief, before the code:

1. Each Claude launch of a task with switches carries them in its
   `--settings` JSON; no settings file is written.
2. The switches are kept on retry, park, and resume, and cannot change
   once a session has started, so an arm stays one arm.
3. Shown in `plan` and `status`, and named in the launch's event.
4. A harness that cannot take a switch is refused, saying so, never
   started with the switch ignored.
5. Only switching off: no free-form settings, nothing that widens a
   permission.

## Scope

- `src/core/switches.ts`: the names each switch takes, what Claude and
  Codex are given, Codex's refusal, the shown text.
- `src/adapters/harness.ts`: `LaunchSpec.switches` into each command.
- `src/db.ts`, `src/store.ts`: `tasks.skills_off` and `tasks.plugins_off`,
  JSON lists.
- `src/tasks.ts`, `src/cli.ts`: the `task add` flags and the
  `task skills-off|plugins-off` commands.
- `src/launch.ts`: plan's refusal and preview, the launch's switches,
  refusal, and event; `src/view.ts`: status's `Off` line.
- `docs/agent-harnesses.md` section 8: what each harness was shown to take.
- Out of scope: the A/B test itself, and a derived task inheriting its
  source's switches (a derived task starts with none).

## Evidence

Measured 2026-12-07 with Claude Code 2.1.337 and codex-cli 0.173.0, in
scratch directories, with every switch on the command line
(`docs/agent-harnesses.md`, section 8, has the commands):

- `enabledPlugins: {"superpowers@superpowers-marketplace": false}` in
  `--settings`: the session's plugin list and skill listing lost the
  plugin and all 14 of its skills.
- `skillOverrides: {"scratch-probe": "off"}`: a project skill vanished from
  the transcript's `skill_listing` attachment (43 skills to 42).
- `skillOverrides` for `superpowers:systematic-debugging`, keyed with or
  without the plugin prefix: the skill stayed listed. **This is the skill
  the first A/B test is about.**
- `permissions.deny: ["Skill(superpowers:systematic-debugging)"]`: the
  skill stayed listed, and a call to it returned `Skill execution blocked
  by permission rules`.
- Codex, `-c skills.config=[{name="scratch-probe",enabled=false}]`: the
  rollout named the probe skill twice without the flag, never with it.
- No Codex plugin is installed on this machine, so no Codex plugin switch
  was checked.
- A skill served by a skills MCP server is another route to the same skill
  (`mcp__skills-mcp__technical-prose`; review round 1, finding 2). Claude:
  `permissions.deny: ["mcp__*__technical-prose"]` removed exactly that tool
  from the session's tools (33 skills-mcp tools to 32). Codex:
  `-c mcp_servers.skills.disabled_tools=["technical-prose"]` left the
  session without it (no `McpToolCall`; the control run called it). That
  `-c` list replaced the profile's own `disabled_tools`
  (`codex mcp get skills --json` on a scratch profile), and a quoted
  server name broke the config load.
- The reviewer measured that a `skills.config` override does not re-enable
  a skill the profile disables (finding 3); the first draft of
  `docs/agent-harnesses.md` claimed it replaced the profile's list, which
  was not measured.

## Design and Implementation

- Stored on the task, read at each launch: start, retry, the watcher's
  delayed start, and resume all build the command from the task row, so
  criterion 2 needs no copy per participant. A change after a session has
  started is refused (`startedReason`, as for the brief).
- Claude: each skill is set `off` in `skillOverrides` and denied as
  `Skill(<name>)`; each plugin is `false` in `enabledPlugins`. The deny
  covers the plugin skills that `skillOverrides` misses; it narrows
  permissions, so criterion 5 holds. Existing allow rules stay beside it.
- A kebab-case skill name is also turned off as a skills server's tool:
  for Claude a `mcp__*__<skill>` deny rule; for Codex, `disabled_tools` on
  each MCP server whose name says skill, merged with the list Codex
  already applies there, so no tool it disables comes back on. Callboard
  asks Codex for that list (`mcp list`/`mcp get --json`, under the
  session's profile, in its worktree, with the repository trusted as the
  launch trusts it) rather than parsing TOML: review round 3 found the
  first parser dropped a single-quoted list, missed a trusted project's
  layer, and skipped a quoted `[mcp_servers."skills"]` header. A server
  whose name `-c` cannot address, or no answer from Codex, refuses the
  launch, and `plan` shows it blocked. A server Codex reports disabled is
  left out (review round 5: a disabled dotted server had refused a valid
  launch).
- The switches are read, and checked against the harness, in the
  transaction that records the launch, and `task skills-off|plugins-off`
  checks and writes in one transaction too. Review round 1 (finding 1)
  showed a change made while the start created the worktree reported
  success and missed the first launch; `test/cli-switches.test.ts`
  reproduces that ordering with a `post-checkout` hook.
- Codex: each skill goes in one `skills.config` override. A plugin is
  refused for a Codex role when the task is planned, when the switch is
  set on a task planned with Codex, and, as a backstop, at launch.
- Names are checked (`[A-Za-z0-9_.-]`, one optional `plugin:` prefix for a
  skill; `name@marketplace` for a plugin), so neither TOML nor a
  permission rule can be broken by a name.

## Outcome

Shipped in PR #122, merged from the branch `skills-off`. The review
converged at 1ad4fe1 after three rounds of findings (the launch race, the
MCP route, Codex config layering, and a disabled server that refused a
valid launch); the reviewer checked the Codex cases against codex-cli
0.173.0 independently. A full `callboard check` passed on a clean tree at
1ad4fe1.

Criteria 1 to 5 are covered by
`test/switches.test.ts`, `test/harness.test.ts`, and
`test/cli-switches.test.ts`: the last runs `start` and `retry` against a
stand-in tmux and reads the `--settings` JSON each launch passed. Park
and resume reach the same launch function and were not run separately.

For the systematic-debugging A/B test, the arm with the skill off still
sees it listed and is refused when it calls it; the alternative,
`--plugins-off superpowers@superpowers-marketplace`, removes every
superpowers skill and hook, TDD's included. The A/B replay itself has
not run; its result belongs to a later entry.

## Deferred or Reopen Items

- If a later Claude Code applies `skillOverrides` to plugin skills, the
  skill would vanish from the listing too; recheck with the commands in
  `docs/agent-harnesses.md` section 8 when the harness updates.
- A Codex plugin switch, once a Codex plugin is installed to check one.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" kept the
  by-hand harness checks (Claude Code 2.1.337, codex-cli 0.173.0, which CI
  lacks) apart from the full check, and the reviewer's independent Codex
  checks apart from the author's report.
- **Friction** — the developer wants PR bodies under about 400 words; the
  skill says to impose no fixed word count. The body came to about 460
  words with its commit-pinned links. The ask for approval said so and
  offered to cut "Where to look", instead of cutting it unasked.

## Appendix: Skills Invoked

- `superpowers:test-driven-development` — each test shown failing before
  its code.
- `engineering-journal` — this entry.
- `pr-guide` (beta) — the PR body.
