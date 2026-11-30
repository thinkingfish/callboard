// Named scenarios: runs written by hand as event logs, each reproducing one
// interleaving on purpose. A log is replayed as written (an event that does
// not apply is skipped), then the run goes on fairly, as any replay does.
import { WELL_BEHAVED } from './harness.ts';
import type { Entry, RunConfig } from './scheduler.ts';

export interface Scenario {
  name: string;
  cfg: RunConfig;
  log: Entry[];
}

const quiet = (seed: number): RunConfig => ({
  seed,
  author: { harness: 'claude', mis: { ...WELL_BEHAVED } },
  reviewer: { harness: 'claude', mis: { ...WELL_BEHAVED } },
  findingsRounds: 1,
  concurrency: 0,
  prFlow: false,
  dev: { type: 0, draft: 0 },
  maxEvents: 0,
  fairEvents: 300,
});

const steps = (who: 'author' | 'reviewer', n: number): Entry[] => Array.from({ length: n }, () => ({ e: { k: 'actor', who } }));

/**
 * The handoff race (callboard.31): the agent replies before Callboard has
 * recorded that it delivered the handoff.
 *
 * Callboard pastes the first review request into the reviewer's session and
 * presses Enter. Before its process reads the clock again (pause 2 of the
 * pass: after the settle wait and the paste's wait, right after the Enter),
 * the reviewer takes the prompt, signs round 1 with findings, and stops; its
 * prompt hook and its Stop hook reach the spool. Only then does Callboard
 * record the delivery.
 *
 * Before callboard.31, Callboard stamped its own "delivered" event at that
 * moment, after the reviewer's Stop: ordered by time, the reviewer's last
 * event was the delivery, so Callboard held it working for good, and the
 * re-review request waited on an idle reviewer. Since, the event is stamped
 * when typing began, and the exchange goes on to the close.
 */
export const HANDOFF_RACE: Scenario = {
  name: 'handoff race: the reviewer replies before Callboard records the delivery',
  cfg: quiet(31),
  log: [
    // Both sessions start; the author drafts, commits, and submits; the reviewer says it is ready.
    ...steps('author', 6),
    ...steps('reviewer', 4),
    // The pass that delivers the review request; the reviewer's whole turn happens right after the Enter.
    { e: { k: 'tick' }, during: [[2, steps('reviewer', 5).map((x) => x.e)]] },
    // From here the run goes on fairly: the author answers round 1, and the re-review request is created.
  ],
};

export const SCENARIOS: Scenario[] = [HANDOFF_RACE];
