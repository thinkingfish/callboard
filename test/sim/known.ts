// Invariant failures the simulator has found that are not fixed yet. A run
// that fails one of these reports it as known, with what is known about it,
// instead of failing npm test; its minimal run is kept as a regression with
// a todo (test/sim/regressions/). Remove an entry with the fix that ends it:
// the regression then runs as a plain test.
import type { InvariantName } from './invariants.ts';

export interface Known {
  id: string;
  inv: InvariantName;
  /** Matches the failure message's violation line. */
  match: RegExp;
  what: string;
}

export const KNOWN: Known[] = [
  {
    id: 'rounds-before-at-ingest',
    inv: 'prediction-history',
    // Recorded as many as the thread held when Callboard read it: that mechanism, and no other miscount.
    match: /S\d+ recorded with (\d+) round\(s\) before it, submitted with \d+, when Callboard read it \1\b/,
    what: 'Callboard records how many rounds preceded a submission when its pass ingests the submission, not when the author submitted it. '
      + 'A reviewer round signed in between counts as before the submission, so Callboard asks for a review of a commit already reviewed, '
      + 'or of one the converged round covered. Found by the simulator on 2026-11-30; see docs/journal/2026-11-30-sim-engine.md.',
  },
];

export function knownIssue(inv: InvariantName, message: string): Known | undefined {
  return KNOWN.find((k) => k.inv === inv && k.match.test(message));
}
