---
status: shipped
opened: 2026-12-24
updated: 2026-12-25
prs: [171]
beta_skills: [pr-guide]
---

# Show which workspace a console is for

Callboard task `callboard.187` on `workspace-banner`.

## Goal

The developer runs one console per workspace, each in a browser tab. Every
tab had the same title and an empty icon, and only a dim word in the status
line told the pages apart. Make the workspace obvious at a glance, above all
in the dialogs that act.

## Decisions

**The color is kept, not derived.** A color worked out from the sorted
names, or from a hash with probing, changes when a workspace is added. The
pick is stored in a new column, `clients.color`, when `workspace set` adds
the workspace; opening an older database fills it in, oldest workspace
first.

**The pick never reads a name.** It takes the first palette color no
workspace has or shows. A hash would let a workspace's color confirm a guess
at another's name. In order, it says at most how many came before. A
workspace's board carries its own color only.

**An override does not move the others.** If the developer sets a color
another workspace has, both show it, and `pref set` says so without naming
the other. Moving the other would break "the same after every restart". A
new workspace avoids both the overriding color and the one kept under it.

**One value per color in every theme.** The tab's icon sits in the browser's
own bar, whatever the page's theme, and a workspace should not change color
with `T`. Each fill is dark enough for white text; the lowest is 5.4:1.

**Eight colors.** Red is left out because the page uses it for what is
wrong, and it sits too close to orange. Indigo sits too close to blue.

**Dialogs.** Each dialog object says its workspace (`ws`), and `showDialog`
draws the strip, so a new dialog without one reads "Workspace not known" in
an all-workspaces console rather than nothing. In a workspace's console the
strip is always the console's. Attention items now carry their workspace,
since a closed task is not on the board and a delegate's question names no
task. The strip sticks to the top while a long dialog scrolls. Close, start,
park, and delivery ask `y/n` on the command line, so the name goes before
the question there.

**The new-task form settles its workspace when it is sent.** The plan step
used to read the form's selectors again, so a choice changed while the tasks
were being added labeled them with the wrong workspace (review round 1).
Now the initiative and workspace are taken as the form is sent and shown on
the plan, and their selectors stay locked until it ends.

## Verification

`test/workspace-color.test.ts`, `test/cli-workspace-color.test.ts`,
`test/board.test.ts`, and `test/console-page.test.ts` cover the pick, the
upgrade of an older database, the override and its refusal, the title and
icon, the all-workspaces console, the dialogs, and contrast over the palette
and the themes. The layout was checked in headless Chromium at 1280 and 360
pixels wide, in all three themes, with a name too long for two lines.

## Limits

Safari before SVG icons shows no icon in the tab; the title still names the
workspace.

## Outcome

Shipped in PR #171, which merges the branch `workspace-banner`. Each console
names its workspace on that workspace's color in a banner, the browser tab,
and every dialog; `workspace.color` overrides the color picked.

- **Review.** `codex-reviewer` raised two findings in round 1: the launch plan
  could name the wrong workspace, and an open new-task form failed on a board
  that was only an error. Both are fixed, each with a test that failed first.
  The review converged on f132906.
- **Check (measured).** `npm run check` passed on a clean tree of f132906 in
  20m 47s, recorded by `callboard check`: 1,227 unit and CLI tests and 165
  end-to-end tests.
- **Not verified.** Safari was not checked. No automated test covers layout.
  The browser check came before the new-task form fix, which only the page
  tests cover.

## Skill Feedback

### pr-guide (beta)

- **Confirmation** — "Direct review attention" asks where a missed defect
  would cost most. That put the dialog naming the wrong workspace, which
  review had found once, in a section of its own.

## Appendix: Skills Invoked

The session's context was compacted during the work, so this list may be
incomplete.

- `test-driven-development` — failing tests before the change and the fixes.
- `receiving-code-review` — checking the round 1 findings before fixing them.
- `review-exchange` — the author round.
- `pr-guide` (beta) — the PR body.
- `engineering-journal` — closing this entry.
