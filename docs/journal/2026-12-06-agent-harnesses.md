---
status: shipped
opened: 2026-12-06
updated: 2026-12-06
prs: [118]
beta_skills: [pr-guide]
---

# Record what Callboard needs to know about each agent harness

## Goal

The developer wants to try Antigravity's CLI (`agy`) as a third harness,
first as the workspace's advisor (`advisor.harness`,
`src/advisor.ts:278`). Before anything is built, the facts Callboard
depends on, for Claude Code and Codex too, go into one structured
reference: `docs/agent-harnesses.md`. Its last section decides whether an
agy harness is worth building, and for which role.

Lifecycle: single PR. This entry closes when the document merges.

## Decision Criteria

Written at the start, from the task's brief (callboard.137):

1. Each of the eleven questions has an answer per harness, each with a
   file and line in `src/` or a command run and its output; an answer
   that was not checked says so.
2. agy is a go for a role only if, in a tmux session launched as Callboard
   launches one, it can (a) take a multi-line bracketed paste and submit
   it, (b) give harness evidence of startup and of each prompt's receipt,
   (c) show working and idle in a way Callboard can read, and (d) exit
   cleanly on a typed command. A role is a no-go if its usual commands
   cannot run without the developer answering a dialog.

## Scope

In: reading Callboard's harness code; running agy in a scratch git
repository under `/tmp`; `codex sandbox` to settle one sandbox question.
Out: any code change (the brief forbids one; work that follows goes to
ideas), opening credential files, and reading conversations other than
those these runs created.

## Evidence

Measured on 2026-12-06: Linux 7.0, tmux 3.6, Claude Code 2.1.337,
codex-cli 0.173.0, agy 1.5.25. The document cites each result; these
shaped the decision:

- **Auto mode is unavailable here.** Every `agy --mode auto` run printed
  `warning: --mode auto is not available: AppArmor restricts unprivileged
  user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1 …);
  continuing in the default mode.` In default mode, the TUI asked before
  each shell command, and `-p` denied them.
- **Allow rules work per session.** `--settings` with
  `permissions.allow: ["command(git rev-parse)", "command(mkdir)", …]`
  let those commands run headless, matched by prefix. A redirect into
  `.git` under `command(printf)` was still refused.
- **`accept-edits` works here and covers file edits.** Added in review
  round 1: `agy --mode accept-edits --add-dir <dir> -p` printed no
  warning, wrote a new file in the added directory with its file tool
  without asking, and still denied `git log -1 --format=%h`. The
  stream-json event for that denied step said `DONE`; the transcript said
  `CANCELED`, and the result's `denied_actions` named it.
- **Hooks give the evidence Callboard needs, from a file only.** A
  workspace `.agents/hooks.json` fired `SessionStart`, `PreInvocation`,
  `PostInvocation`, `PostToolUse`, and `Stop` with `conversationId` and
  `transcriptPath`; `PreInvocation`'s `lastUserInput` carried a pasted
  `[callboard handoff H9999]`. `--settings` refused `hooks`. A
  `PreToolUse` hook printing `{}` denied every tool call.
- **Delivery and exit work.** A three-line `paste-buffer -p` followed by
  Enter 400 ms later was submitted as one prompt. `/exit` ended the pane
  within 1 s, status 0.
- **The login is in the OS keyring.** Under an empty `HOME`, `agy usage`
  answered for the same account; its log said `ChainedAuth: authenticated
  via keyring`.
- **The status line carries quota and state** (`quota` buckets with
  `remaining_fraction`, `agent_state`), but its `transcript_path` names a
  directory that does not exist.
- **Codex's workspace-write sandbox, from a linked worktree, cannot write
  the common git directory.** With `/tmp` excluded from its writable
  roots, `codex sandbox` refused both `mkdir <common>/review-feedback/x`
  and `git add` (`index.lock: Read-only file system`). The first attempt,
  with `/tmp` writable, succeeded at the first and misled; the scratch
  repository was under `/tmp`.

Runs, all short: six `agy -p` runs (the sixth for review round 1), one TUI session, `agy usage`,
`agy models`, an `agy acp` initialize, and two `codex sandbox` commands.
One `agy -p` run with `--dangerously-skip-permissions` was refused by this
session's own permission classifier and not run; the per-session allow
list was used instead.

## Design and Implementation

No code. `docs/agent-harnesses.md` holds the reference: a version table,
one table per question with a row per harness, and the agy decision.

## Outcome

Shipped on branch `agent-harnesses`, PR #118, which merges it:
`docs/agent-harnesses.md`, this entry, and a line in `AGENTS.md`. Review
converged in round 3 at 1737ab0; `npm run check:quick` passed there
(typecheck, 77 unit and 22 CLI files; the docs-only scope needs no
end-to-end file). The reviewer spot-checked every `src/` citation and did
not rerun the agy or Codex experiments.

Against the criteria: (1) met; the unchecked answers are marked. (2) agy
passes (a) through (d) in the TUI: paste, `SessionStart` and
`PreInvocation` evidence, spinner, idle prompt, and status line state,
and `/exit`. The roles split on the last clause. The advisor writes its
briefings and answers in directories its launch adds, runs `callboard …`
commands, and may read code and run tests and git commands (review round
1 corrected the first draft, which said it ran only `callboard …`
commands). `accept-edits` covers its file writes, and a per-session allow
list can cover its usual commands, though that list was not tried; any
other command stops at a dialog. So: go for the advisor, unattended only
once auto mode is allowed on this machine, which is the developer's
system decision. The author and reviewer need `git review-note` and
commits, which ask without auto mode: no-go for now. Reopen for them when
auto mode works here and a run shows `git review-note` writing the bridge
unprompted.

## Derived Documents

- `docs/agent-harnesses.md` (new).

## Deferred or Reopen Items

Proposed as ideas with `callboard idea propose --task callboard.137`:

- Build the agy harness for the advisor role (the pieces and sizes are in
  the document).
- Try Codex 0.173's hooks (`codex features list` shows `hooks` stable) as
  a replacement for `notify`.
- Let Codex sessions outside a lane write the review bridge store and
  their worktree's git directory, which workspace-write makes read-only.

Not checked: agy's exit with background work running, its subagents'
transcripts, skills seen in its hooks, ACP prompting, and agy inside a
lane.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Report validation at its actual strength" kept three
  claims apart in the body of PR #118: the author's agy and Codex runs, the
  reviewer's spot check of the `src/` citations, and the recorded quick
  check. The body says the reviewer did not rerun the experiments, instead
  of implying it.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
- `pr-guide` (beta) — the body of PR #118.
