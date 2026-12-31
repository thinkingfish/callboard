// When Callboard tries something again by itself: the one rule, for all of it.
// Two things decide. Where a call to GitHub did not get through, trying again
// costs nothing and what GitHub has is read first, so it goes on for as long
// as the outage does. Any other failure may not pass by itself, and a try
// costs a session's start or a prompt, so there are three more, and then
// whoever sees to it is asked.

/** What failed: GitHub was not reached, or anything else. */
export type Failure = 'unreachable' | 'other';

/** The pauses after a first, second, and third failure in a row of any other kind; the fourth is the last. */
export const PAUSES_MS: readonly number[] = [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

/** How long to wait after this many failures of one kind in a row, or null when it is not tried again by itself: after an unreachable GitHub a minute, twice as long each time, at most half an hour. */
export function pauseMs(failure: Failure, failures: number): number | null {
  return failure === 'unreachable' ? Math.min(60_000 * 2 ** (failures - 1), 30 * 60_000) : PAUSES_MS[failures - 1] ?? null;
}
