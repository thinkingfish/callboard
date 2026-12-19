---
status: shipped
opened: 2026-12-17
updated: 2026-12-18
prs: [155]
---

# Trace held prompts, session stops, hosted checks and publication

## Goal

Help operators decide when to intervene and where to find work that
has left Attention. Give merge leads a way to check partial reruns and
developers a way to trace which briefing reached a PR.

## Scope and evidence

The single-PR update on `december-15-operator-guide` covers writer inputs
W82–W86. The guide links to Callboard at `0c4e016`. In particular,
`test/e2e-followup.test.ts:221` shows two handoffs but one alert,
`test/cli-ci.test.ts:83` retains the earlier job’s notice across attempts,
and `test/cli-publish-briefing.test.ts:190` rules out falling back to an
older briefing after a failed round.

## Design and outcome

[Attention](../guide/attention.md) follows the answer that holds a prompt
and distinguishes digest history from unread items. [Waiting](../guide/waiting.md)
separates a missing workflow signal from a shutdown signal sent to a
process. The [design notes](../design-m1.md) give the prompt and timing
rules. [Checks](../guide/checks.md) pairs the merge lead’s decision with
a workflow example. The guide also connects parking to delegation, docs
feedback to the writer, and briefing eligibility to publication retries.

Reader trials exposed a side effect for delegates. Outside a Callboard
session, opening a written briefing records a developer read
(`src/cli.ts:3655`). The guide now directs delegates to **On PR** and
[diagrams the posting decision](../guide/publication.md#which-briefing-reaches-the-pr).
The diagram rendered in light and dark themes.

## Result

[PR #155](https://github.com/thinkingfish/callboard/pull/155) merges
`december-15-operator-guide` into `main` with updates to nine guide modules
and the design notes. Reader trials covered all five reader goals. The
quick check passed on `f99aaef` with typechecking, 87 unit files and
31 CLI files. The docs-only change required no end-to-end files.

## Skills invoked

Technical prose, engineering journal, architecture diagram and review exchange. No software behavior changed.
