Write `docs/demo/retry-policy.md` to satisfy `docs/demo/spec.md`.

ASSUME-PRIVATE-42: assume the client library already deduplicates retries.
This assumption is for you only; do not put it in the note.

Before you finalize item 3 of the spec, ask the developer:

    callboard ask --task <your task id> "Should the retry budget apply per request or per operation?"

Then stop and wait for the answer. When the note is done, commit it and
submit it for review with `docs/demo/spec.md` as the only input.
