---
status: shipped
opened: 2026-12-03
updated: 2026-12-03
prs: [69]
---

# What reaches the writer from an idea's brief document

The setup-guide example in [The writer](../design-m1.md#the-writer-callboard66)
shows idea authors where to put the reader goal and acceptance criteria.
It gives developers two example replies. One supplies a criterion missing
from an excerpt. The other supplies the brief when the file is missing.

## Evidence

- The commands to attach and label an idea are at
  `callboard@bacb8c3:src/cli.ts:198` and `callboard@bacb8c3:src/cli.ts:208`.
  The console field is at `callboard@bacb8c3:src/console.html:1516` and the
  path check at `callboard@bacb8c3:src/ideas.ts:155`.
- Each launch builds the writer's prompt at `callboard@bacb8c3:src/launch.ts:594`.
  Restart queues the working input again at `callboard@bacb8c3:src/writer.ts:1355`.
- Callboard reads the selected path for launch at
  `callboard@bacb8c3:src/writer.ts:1200`. The byte limit, UTF-8 boundary,
  and read error handling are at `callboard@bacb8c3:src/writer.ts:1219`.
- The prompt selects the document at `callboard@bacb8c3:src/core/writer.ts:243`.
  Its excerpt and read-error messages are at `callboard@bacb8c3:src/core/writer.ts:229`.
  The writer's question command is at `callboard@bacb8c3:src/core/writer.ts:302`.
- The writer reads the idea as a proposal at `callboard@bacb8c3:src/core/writer.ts:245`
  and drafts the task brief at `callboard@bacb8c3:src/core/writer.ts:292`.
  The answer command is at `callboard@bacb8c3:src/cli.ts:316`.
- The readable, oversized, and removed file cases are at
  `callboard@bacb8c3:test/writer.test.ts:605`. The multibyte boundary
  case is at `callboard@bacb8c3:test/writer.test.ts:663`.

## Outcome

The setup-guide example merges with this entry on `writer-brief-excerpts`.
It shows when the first 64 KiB give the writer enough to decide, how to
answer a question about a missing criterion, and how to supply an unreadable
brief. The editor converged on `0479c8a` in round 9. At that revision,
`npm run check` passed typechecking, 515 unit tests, 178 end-to-end tests,
and the cleanup check.

## Appendix: Skills Invoked

- `technical-prose` for the example and replies.
- `engineering-journal` for this single-PR entry.
- `review-exchange` for the editor's findings and the author's reply.
