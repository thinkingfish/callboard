// What Callboard does next with a task's PR: push the converged commit, open
// the PR, set its text, mark it ready, or leave it be. One pure function
// decides, and src/publishing/publish.ts reads the facts it asks for and does what it
// says. test/publishing/publish-decision.test.ts checks it in every case.

/** The latest attempt at a step for what it is for now: none, or one that ended well; one that failed, which waits for the developer, or for its next try by itself; or a failed one to try again now. */
export type Attempt = 'none' | 'failed' | 'retry';

/** What the decision depends on. */
export interface Facts {
  /** A write to GitHub of this task's has no recorded outcome yet. */
  writeUnderWay: boolean;
  /** Whether the developer approved a title and body, and whether that was before Callboard published any. */
  approval: 'none' | 'before-publishing' | 'yes';
  /** Automatic delivery is on for the task. */
  delivery: boolean;
  /** The latest submission's review converged: its commit is the converged commit. */
  converged: boolean;
  /** The task is parked, or being parked. */
  parked: boolean;
  /** pr.draft-at-convergence was on when Callboard first saw the round that converged. */
  draftAllowedThen: boolean;
  /** pr.draft-at-convergence is on now. */
  draftAllowedNow: boolean;
  /** The PR on record, as last read; unread before the first read. */
  pr: 'none' | 'unread' | 'draft' | 'ready' | 'closed' | 'merged';
  /** GitHub has an approved text on the PR that is not on record: no answer to Callboard said so, or the developer set it by hand. */
  hasApprovedText: boolean;
  /** The converged commit has changes beyond the base. */
  hasCommits: boolean;
  /** Its commits hold a name marked private. */
  privateCommit: boolean;
  /** GitHub has it on the PR's branch. */
  pushed: boolean;
  pushAttempt: Attempt;
  /** Whether origin pushes to the repository checked, where the PR is; wait while the PR's head is not read. */
  destination: 'ok' | 'wait' | 'problem';
  /** It descends from the branch on origin, so a push needs no force. */
  descends: boolean;
  draftAttempt: Attempt;
  openAttempt: Attempt;
  /** The text to publish next holds a name marked private: the approved one, or with none approved the placeholder. */
  privateText: boolean;
  /** The PR is on record as carrying the latest approved text. */
  textSet: boolean;
  bodyAttempt: Attempt;
  /** The developer asked for the PR to be marked ready, and it was not yet. */
  readyWanted: boolean;
  /** The PR was read since Callboard last changed it. */
  readSince: boolean;
  /** Its head is the converged commit. */
  headConverged: boolean;
  /** Counts only from the developer's request on. */
  readyAttempt: Attempt;
  /** Its text on GitHub is not the approved one: someone edited it. */
  textEdited: boolean;
  /** Where the PR merges into: retarget, a branch its task no longer builds on; changed, one that is nobody's but whoever set it. ok for a task never stacked. */
  base: 'ok' | 'retarget' | 'changed';
  retargetAttempt: Attempt;
  /** The converged commit does not stand on what it should (src/core/stackwork.ts). */
  rebaseOwed: boolean;
  /** GitHub has the commit it builds on, so a push publishes no other task's work. */
  belowThere: boolean;
  /** The check for private names, held against its base as GitHub has it now: that holds what the check left out as published, or a new check without that is clean. */
  scanHolds: boolean;
  /** What the task stands on changed, and GitHub does not show it yet. */
  movePending: boolean;
  /** A forced push reaches only the repository checked, and there the branch is neither the task's base nor the default branch. */
  forceable: boolean;
  /** The branch's head on GitHub is a commit that a push of Callboard's put there, or one the developer allowed it to replace. */
  ours: boolean;
  /** It builds on no other task's branch, GitHub shows that, and no task it depends on is still to merge. */
  atBottom: boolean;
}

/** The facts, each read when it is asked for: one may cost a call to git, or throw that GitHub has not answered yet. */
export type Ask = { [K in keyof Facts]: () => Facts[K] };

export type Act =
  /** Nothing is left to do, or it is not Callboard's to do. */
  | { do: 'nothing'; why: string }
  /** Something is left, which waits for what why says. */
  | { do: 'wait'; why: string }
  /** Record that the PR carries the approved text, then decide again. */
  | { do: 'note-text' }
  /** Push the converged commit, and decide again once that ended well. */
  | { do: 'push' }
  /** Push it over the commit Callboard put there before, with that commit as the lease. */
  | { do: 'force-push' }
  /** Set the branch the PR merges into. */
  | { do: 'retarget' }
  /** draft: open the PR with the placeholder text; open: with the approved one. */
  | { do: 'draft' | 'open' | 'set-text' | 'ready' }
  /** Record a failed attempt, for a reason the developer must see. */
  | { do: 'refuse'; step: 'push'; why: 'destination' | 'force' | 'protected' }
  | { do: 'refuse'; step: 'retarget'; why: 'base' }
  | { do: 'refuse'; step: 'draft' | 'open'; why: 'destination' | 'private text' }
  | { do: 'refuse'; step: 'body'; why: 'private text' };

/** Why a commit waits that may bring GitHub more than was checked for private names. */
export const UNCHECKED = 'what the check for private names took as published is not known to be on GitHub';
/** Why a commit waits whose ground is not on GitHub. */
export const NOT_THERE = 'GitHub does not have what it builds on';

const nothing = (why: string): Act => ({ do: 'nothing', why });
const wait = (why: string): Act => ({ do: 'wait', why });

/**
 * What comes next for a task's PR. The order of the questions is part of it:
 * each is asked only when nothing before it decides, so that GitHub hears
 * nothing of a task that has neither an approval nor a setting that allows a
 * draft. One condition to an if, and none in any other expression: the test
 * takes each out in turn.
 */
export function nextPublish(f: Ask): Act {
  if (f.writeUnderWay()) return wait('a write is under way');
  const approval = f.approval();
  if (approval === 'none') {
    if (!f.delivery()) return nothing('delivery is off');
    if (!f.converged()) return nothing('no review has converged');
    if (f.parked()) return nothing('the task is parked');
    if (!f.draftAllowedThen()) return nothing('drafts were off when the review converged');
    if (!f.draftAllowedNow()) return nothing('drafts are off now');
  }
  const pr = f.pr();
  if (pr !== 'none') {
    if (f.hasApprovedText()) return { do: 'note-text' };
  }
  if (pr === 'merged') return nothing('the PR merged');
  if (pr === 'closed') return nothing('the PR is closed');
  if (pr !== 'none') {
    const base = f.base();
    if (base !== 'ok') {
      if (f.retargetAttempt() === 'failed') return wait("setting the PR's base failed");
      if (base === 'changed') return { do: 'refuse', step: 'retarget', why: 'base' };
      return { do: 'retarget' };
    }
  }

  const converged = f.converged();
  if (converged) {
    // The developer decides the task's close instead.
    if (!f.hasCommits()) return nothing('nothing beyond the base');
    // Its author is told to remove it.
    if (f.privateCommit()) return wait('a private name in the commits');
    if (!f.pushed()) {
      if (f.pushAttempt() === 'failed') return wait('the push failed');
      const to = f.destination();
      if (to === 'wait') return wait("the PR's head is not read yet");
      if (to === 'problem') return { do: 'refuse', step: 'push', why: 'destination' };
      if (f.rebaseOwed()) return wait('its author is to rebase it');
      if (!f.belowThere()) return wait(NOT_THERE);
      if (!f.scanHolds()) return wait(UNCHECKED);
      if (!f.descends()) {
        // A rebased branch: only a forced push would take it, and Callboard makes one only for a rebase it asked for, over its own commit.
        if (!f.movePending()) return { do: 'refuse', step: 'push', why: 'force' };
        if (!f.forceable()) return { do: 'refuse', step: 'push', why: 'protected' };
        if (!f.ours()) return { do: 'refuse', step: 'push', why: 'force' };
        return { do: 'force-push' };
      }
      return { do: 'push' };
    }
  }

  if (pr === 'none') {
    if (!converged) return nothing('no review has converged');
    // Bodies approved before Callboard published were pushed and opened by their authors.
    if (approval === 'before-publishing') return nothing('its author opens the PR');
    if (approval === 'none') return openAs('draft', f.draftAttempt, f);
    return openAs('open', f.openAttempt, f);
  }

  if (approval === 'none') return wait('the text is not approved yet');
  if (!f.textSet()) {
    if (f.bodyAttempt() === 'failed') return wait('the edit failed');
    if (f.privateText()) return { do: 'refuse', step: 'body', why: 'private text' };
    return { do: 'set-text' };
  }

  if (!f.readyWanted()) return nothing('nobody asked for it to be ready');
  if (!converged) return wait('no review has converged');
  if (pr !== 'draft') return wait('GitHub has not said that it is a draft');
  if (!f.readSince()) return wait('the PR is not read again yet');
  if (!f.headConverged()) return wait('the PR is not on the converged commit');
  if (f.readyAttempt() === 'failed') return wait('marking it ready failed');
  if (f.textEdited()) return wait('someone edited its text');
  if (!f.atBottom()) return wait('a PR below it merges first');
  return { do: 'ready' };
}

/** Opens the PR as a draft with the placeholder text, or with the approved one: the same checks for both. */
function openAs(step: 'draft' | 'open', attempt: () => Attempt, f: Ask): Act {
  if (attempt() === 'failed') return wait('opening the PR failed');
  if (f.privateText()) return { do: 'refuse', step, why: 'private text' };
  const to = f.destination();
  if (to === 'wait') return wait("the PR's head is not read yet");
  if (to === 'problem') return { do: 'refuse', step, why: 'destination' };
  if (f.rebaseOwed()) return wait('its author is to rebase it');
  if (!f.belowThere()) return wait(NOT_THERE);
  return { do: step };
}
