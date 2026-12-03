---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# What reaches the writer from an idea’s brief document

The setup-guide example in [The writer](../design-m1.md#the-writer-callboard66)
shows idea authors where to put the reader goal and acceptance criteria.
It gives developers two example replies. One supplies a criterion missing
from an excerpt. The other supplies the brief when the file is missing.

## Evidence

- Callboard reads the selected path for launch at
  `callboard@bacb8c3:src/writer.ts:1200`. The byte limit, UTF-8 boundary,
  and read error handling are at `callboard@bacb8c3:src/writer.ts:1219`.
- The prompt selects the document at `callboard@bacb8c3:src/core/writer.ts:243`.
  Its excerpt and read-error messages are at `callboard@bacb8c3:src/core/writer.ts:229`.
  The writer’s question command is at `callboard@bacb8c3:src/core/writer.ts:302`.
- The readable, oversized, and removed file cases are at
  `callboard@bacb8c3:test/writer.test.ts:605`. The multibyte boundary
  case is at `callboard@bacb8c3:test/writer.test.ts:663`.

## Appendix: Skills Invoked

- `technical-prose` for the example and replies.
- `engineering-journal` for this single-PR entry.
