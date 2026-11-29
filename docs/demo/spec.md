# Demo milestone spec: retry policy note

The note at `docs/demo/retry-policy.md` must state:

1. Which errors are retryable (connection reset, 503) and which are not (400, 404).
2. The backoff: exponential, starting at 100 ms, capped at 5 s.
3. Whether the retry budget applies per request or per operation.

Keep it under 40 lines.
