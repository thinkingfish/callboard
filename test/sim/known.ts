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
    id: 'dead-pane-elsewhere',
    inv: 'close',
    match: /a pass whose tmux was another server had recorded it as gone/,
    what: 'a session seen dead is no longer looked for where it was started, so a pass whose tmux is another server takes it for gone, finishes the close, and leaves its dead pane',
  },
];

export function knownIssue(inv: InvariantName, message: string): Known | undefined {
  return KNOWN.find((k) => k.inv === inv && k.match.test(message));
}
