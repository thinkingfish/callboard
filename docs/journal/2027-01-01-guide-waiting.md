---
status: shipped
opened: 2027-01-01
updated: 2027-01-02
prs: [263]
---

# Tell a queued task from a waiting launch

## Goal and outcome

Developers running several tasks need to find the blocker and know who
can act. The `guide-waiting` branch for main puts the two position labels
side by side, separates stopped sessions by case and starts scheduled
merge diagnosis with the Schedule line. Attention identifies the owner
and Delegation explains when an item comes back. This single-PR effort
changes only Markdown.

## What still applied on main

I first compared the guide and code at callboard@0080f65 and rechecked
Waiting after merging main at callboard@871fd4d.

- I474. Ideas already covered queue moves, refusals and bottom-up merges.
  Workspace already taught and indexed `initiative edit` and showed
  `:initiative`. I added the console move, a branching example and the
  single-task labels. The direct start example changed after #264.
  A new start now waits if it would take a place an older launch in the
  same workspace could use under its own limit (src/gate.ts:316).
  I left out the drawing characters because the state words and **Needs**
  work without them.
- I463. Waiting already gave the correct fetch wording and workspace
  boundary. Attention and Delegation already covered the single requester,
  shortage, cleanup and resume rules. I distinguished idle turns, explained
  the two close grants and added standby priority. I left out event log
  details and internal timing calculations. The status message tells
  operators enough to decide whether to wait.
- I526. Checks already explained dispatch elsewhere. The example now links
  there. Schedule policy stays beside the no-checks warning. I moved
  troubleshooting out of the setup steps and updated the watcher link.
- I323. Delegation already explained restored access and retiring notes.
  I added when to end the old session. The handoff example already used
  Tab to reach Send answer. An advisor box depends on the question.
  Publication already identified the selected briefing. Its full text
  reaches the check, so Action Items apply only to older briefings
  (src/advisor.ts:3536, src/core/advisor.ts:90).

## Verification

Two docs-only readers found the launch checks and the ownership rules.
The first had to guess where to look for a planned role missing from
Waiting and correctly found Attention’s launch checks. I linked them
from Waiting step 4. The second reported no guesses.

The editor’s trials exposed a risk in that shortcut. A planned role
can belong to a held task. Waiting and Attention now point to **Start**
before a developer can override the hold. I also redirected links to the
moved schedule advice. Later trials showed why developers need the
unfiltered views. The guide now uses them to check other workspaces’
memory reservations and a lead’s remaining grants before exiting.

## Skill feedback

Technical prose helped put the displayed labels before the exceptions.
The journal’s single-PR format kept the audit out of the guide.

## Skills invoked

- technical-prose
- engineering-journal
- review-exchange
