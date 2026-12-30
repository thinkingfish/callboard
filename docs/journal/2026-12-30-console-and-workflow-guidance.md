---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [212]
beta_skills: [sharable-artifact]
---

# Decide when to act on a console notice, verdict or check

Callboard task `callboard.245` on `console-and-workflow-guidance`.
This single PR updates the guides, design references, agent instructions
and one queue comment. It changes no runtime behavior.

## Decisions and evidence

A reader needs to tell what Callboard has already done before retrying.
The examples use the evidence available at each decision.

- A waiting launch and a requested launch can both coincide with an
  unreachable server. [Attention](../guide/attention.md#steps) covers the
  socket check before retry. See `callboard@b1e70c9:src/launch.ts:663`.
- The turn diagram follows the request actually sent. A plan verdict
  and the next code review can share a commit
  (`callboard@b1e70c9:src/core/predict.ts:242`).
- The [publication table](../guide/publication.md#steps) separates
  readiness from approval. The developer can withhold text even after
  publication of the branch (`callboard@b1e70c9:src/publish.ts:745`).
- [Checks](../guide/checks.md) separates deliberate scope exclusions,
  partial results and hosted reruns. The selection at
  `callboard@b1e70c9:test/run.ts:475` supersedes earlier instructions
  that quick always selects every unit file.

## Reader trials

The editor’s first trials found two recovery decisions the guides left
unclear. A board warning can persist as younger boards arrive, and only
retry returns a failed input to the writer queue. The revised guides
distinguish those cases from a first warning and a live writer restart.

A contributor could not replay a simulator failure from the seed count.
I ran `npm run sim -- --closing --seed 42 --no-shrink` and verified that
it printed one event log. Seed 42 closed without failure. A separate
nested test under Node 22.23.2 passed without entering its parent when
filtered by child title alone, so Commands now asks contributors to check
the case name in the output.

The next trials exposed a second use of `[signal-rejected]`. A session
can be refused at the CLI before it queues a signal. Attention now
separates commands a session cannot run from queued signals it can fix.
The advisor instructions distinguish an opening rejected immediately
from one the watcher rejects and reports to the developer.

## Skill feedback

### sharable-artifact

Rendering the delivery figure exposed arrow labels touching the boxes.
Narrowing the two preceding boxes made room without changing the font.

## Appendix: Skills Invoked

- technical-prose for the operator and contributor guides
- sweep-comments for the queue reader
- architecture-diagram for the review and delivery paths
- sharable-artifact for the design page
- engineering-journal for this entry
- review-exchange for the response to reader trials
