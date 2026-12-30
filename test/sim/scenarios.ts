// Named scenarios: runs written by hand as event logs, each reproducing one
// interleaving on purpose. A log is replayed as written (an event that does
// not apply is skipped), then the run goes on fairly, as any replay does.
import { WELL_BEHAVED } from './harness.ts';
import { runSim, type Entry, type RunConfig } from './scheduler.ts';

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
  privateName: null,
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

/**
 * The private-name hold: origin is public, and the author's first draft
 * holds a name the developer marked private (privacy.names). When the
 * review converges on it, Callboard pushes nothing and tells the author to
 * rewrite the name out of every commit; the author does and submits again,
 * and only the rewritten commit, once its review converges and the
 * developer approves the PR body, reaches origin. The publish invariant
 * checks origin after every event.
 */
export const PRIVATE_NAME: Scenario = {
  name: 'private-name hold: a converged draft holding a private name stays off a public origin until rewritten',
  cfg: { ...quiet(7), findingsRounds: 0, prFlow: true, privateName: 'Zanzibar' },
  log: [],
};

/**
 * From draft to ready (pr.draft-at-convergence): the review converges, and
 * Callboard pushes the commit and opens a draft with a placeholder text
 * before the developer approved any; the author asks for the PR body, the
 * developer approves it, Callboard sets it and marks the PR ready, and the
 * developer merges it. The publish invariant checks every call and push.
 */
export const DRAFT_TO_READY: Scenario = {
  name: 'draft to ready: a converged review opens a draft, and the approval marks it ready',
  cfg: { ...quiet(9), prFlow: true, drafts: true },
  log: [],
};

/**
 * The journal's close once the PR is open: with its fields alone, Callboard
 * checks the commit itself and pushes it; with other text too, it waits for
 * a review. The invariants judge each carry from git.
 */
export const journalClose = (text: 0 | 1): Scenario => ({
  name: `journal close: ${text ? 'one that changes other text is reviewed' : 'one of its fields alone needs no review'}`,
  cfg: { ...quiet(10), findingsRounds: 0, prFlow: true, journal: { text } },
  log: [],
});

/**
 * A convergence waiting for a catch-up, after the PR opened: the PR is open
 * on commit W when the developer has the author revise the draft (X). The
 * pass that records X hands its review to the reviewer; before the reviewer
 * signs, the developer has the author revise again (Y). The reviewer then
 * converges on X, but Y waits for review: the history never accepted X's
 * convergence, so Callboard must not push X. The pass that sees it hands Y's
 * catch-up review to the reviewer; before the reviewer signs, the developer
 * has the author ask a question. The catch-up converges while the question
 * is open: it holds the turn, not the review's outcome, so Callboard pushes
 * Y then. The publish invariant judges every push.
 *
 * The log is the quiet run's own up to the pass that opened the PR, then
 * the interleaving above: built by running the quiet run once.
 */
export function catchUpAfterPr(): Scenario {
  const cfg: RunConfig = { ...quiet(8), findingsRounds: 0, prFlow: true, dev: { type: 0, draft: 0, revise: 1 } };
  const first = runSim({ ...cfg, dev: { type: 0, draft: 0 } });
  const opened = [...first.notes].filter(([, ls]) => ls.some((l) => /opened PR #/.test(l))).map(([i]) => i)[0];
  if (opened === undefined) throw new Error(`the quiet run never opened its PR (${first.outcome}: ${first.why})`);
  const revise: Entry = { e: { k: 'dev', a: { act: 'revise' } } };
  return {
    name: 'catch-up after the PR opened: a convergence on a commit the author already replaced is not pushed',
    cfg,
    log: [
      ...first.log.slice(0, opened + 1),
      // The author finishes the turn the PR's opening gave it.
      ...steps('author', 8),
      { e: { k: 'tick' } },
      // X: committed and submitted; the next pass records it and hands its review to the reviewer.
      revise,
      ...steps('author', 8),
      { e: { k: 'tick' } },
      // Y, before the reviewer signs X.
      revise,
      ...steps('author', 8),
      // The reviewer converges on X; the next pass hands it Y's catch-up review.
      ...steps('reviewer', 8),
      { e: { k: 'tick' } },
      // A question, opened before the catch-up signs.
      { e: { k: 'dev', a: { act: 'author-asks' } } },
      ...steps('author', 8),
      { e: { k: 'tick' } },
      // The catch-up converges on Y while the question is open.
      ...steps('reviewer', 8),
      { e: { k: 'tick' } },
    ],
  };
}

export const SCENARIOS: Scenario[] = [HANDOFF_RACE, PRIVATE_NAME, DRAFT_TO_READY];
