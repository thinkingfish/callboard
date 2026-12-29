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
    id: 'I366', inv: 'close', match: /A close has a cause: the watcher closed \S+, but its merge and its acknowledgment both came before its last reopen/,
    what: 'the watcher closes a reopened task whose PR merged again on its next pass (random runs reopen no such task: closingChoices in developer.ts)',
  },
  {
    id: 'I399', inv: 'publish', match: /which brings commits of the local main that origin did not have, and they hold a name marked private/,
    what: 'the scan for private names leaves out commits the local base holds and origin does not, which the push publishes',
  },
  {
    id: 'I400', inv: 'close', match: /An exited leftover is cleaned up: L\d+'s session, which ended before a reopen, is recorded as ended again after it, with no session left to end/,
    what: 'closing a reopened task that was not started again records its old sessions as ended again',
  },
  {
    id: 'I401', inv: 'typed-hold', match: /has not released it since; a close had typed \/exit into it before that, and the task was reopened since/,
    what: 'typing into a session a close typed /exit into holds nothing, also once the task is reopened',
  },
];

export function knownIssue(inv: InvariantName, message: string): Known | undefined {
  return KNOWN.find((k) => k.inv === inv && k.match.test(message));
}
