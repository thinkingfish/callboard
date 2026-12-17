---
status: open
opened: 2026-12-17
updated: 2026-12-17
beta_skills: [sharable-artifact]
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

The guide and both design references are ready for editor review.
Reader trials and the merge decision remain open.

## Skill Feedback

### sharable-artifact (beta)

- **Friction** — The skill calls for publishing the page. This repository
  publishes through PR review, so the revision stays in the existing file.
- **Confirmation** — The stable `pr-body-dialog` anchor gives the recovery
  instructions a home beside the existing keyboard shortcuts.

## Appendix: Skills Invoked

- `technical-prose` for the operator decisions and contributor guidance.
- `sharable-artifact` (beta) for the design page.
- `engineering-journal` for this entry.
