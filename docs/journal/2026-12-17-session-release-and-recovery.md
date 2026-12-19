---
status: shipped
opened: 2026-12-17
updated: 2026-12-18
prs: [154]
beta_skills: [sharable-artifact, pr-guide]
---

# Hand sessions back and recover answers

## Goal and scope

For W88–W92 on `session-release-and-recovery`, help operators decide
when to release a session, retry an answer or restart the writer.
Keep the instructions beside each action. This single PR changes docs only.

## Evidence and decisions

At `callboard@0c4e016`, `src/engine.ts:370` compares the report time with
the last release. A developer can release too soon even after submitting
a message. [Attention](../guide/attention.md) separates that case from
the [delegate’s announcement](../guide/delegation.md), which can cover a
late report by prompt time (`src/delegate.ts:293`).

An edited body’s path leaves its contents uncertain (`src/console.html:3909`).
[Publication](../guide/publication.md) tells the reader what to copy before
switching questions. It also explains why a newer briefing can stay local
while the digest links to an earlier round (`src/briefingpost.ts:45`,
`src/digest.ts:75`).

The [writer guide](../guide/writer.md) uses the role and path printed by
`src/docs.ts:368` to identify the session. A waiting input has several
possible causes (`src/writer.ts:1413`). The [two writer rejections](2026-12-16-writer-close-rule.md)
show why the operator needs the rollout to diagnose a denial.

## Outcome

The first reader trials exposed ambiguity about who can release early
and where to compare an answer. The console checks the timeline’s answer
but displays the question and status in the thread pane
(`src/board.ts:611`, `src/console.html:868`). The guide now directs
readers to the task log for the recorded text (`src/cli.ts:4414`).
Further trials showed that readers needed the link between a new
approval and a later comment, the editor’s participant ID, and a way
to locate the writer’s rollout. The guide now gives those steps and the
harness reference quotes the writer’s rule in full.

PR #154 merges the guide, harness reference and design updates from
`session-release-and-recovery` into `main`. The editor ran reader trials
for all six goals and converged in round 15 at `a4e6e1c`. The recorded
quick check passed typechecking, 87 unit files and 31 CLI files.

The delegate trial exposed a limit that still requires coordination.
While an announcement is open, Callboard can count a developer’s prompt
as the delegate’s. The guide tells the delegate to leave release to the
developer if both typed into the session.

## Skill Feedback

### sharable-artifact (beta)

- **Friction** — The skill calls for publishing the page. This repository
  publishes through PR review, so the revision stays in the existing file.
- **Confirmation** — The stable `pr-body-dialog` anchor gives the recovery
  instructions a home beside the existing keyboard shortcuts.

### pr-guide (beta)

- **Friction** — A summary of the trials as six successes would have
  hidden the delegate’s remaining risk. The PR body reports coverage
  and names that limit separately.
- **Confirmation** — Opening with a release that succeeds too early
  explains why the guide asks readers to check the last turn’s report.

## Appendix: Skills Invoked

- `review-exchange` for the response to the editor’s reader trials.
- `technical-prose` for the operator decisions and contributor guidance.
- `sharable-artifact` (beta) for the design page.
- `engineering-journal` for this entry.
- `pr-guide` (beta) for the PR body.
