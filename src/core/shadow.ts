// Evidence for judging one shadow prediction: what happened next in the
// exchange, the handoff or relay that carried the turn, and a suggested mark.
// Pure: the caller reads the events (src/review.ts); the console and the CLI
// review both show what this returns.
//
// The suggestion is only a suggestion. Nothing saves it by itself: the
// developer's key is the judgment.

export const WRONG_REASONS = ['wrong-role', 'wrong-account', 'missed-pause', 'other'] as const;
export type WrongReason = (typeof WRONG_REASONS)[number];

export const REASON_HELP: Record<WrongReason, string> = {
  'wrong-role': 'named the author when it was the reviewer, or the reverse, or an agent when it was your call',
  'wrong-account': 'right party, wrong profile',
  'missed-pause': 'named an agent while the exchange was really waiting on you',
  other: 'anything else, such as the right party for the wrong reason (needs a note)',
};

/** A recorded prediction, as the predictions table holds it. */
export interface Predicted {
  id: number;
  at: string;
  /** Rounds in the thread when it was recorded. */
  rounds: number;
  /** author | reviewer | worker | converged | finished | waiting-on-yao */
  next: string;
  agent: string | null;
  profile: string | null;
  reason: string;
}

/** Who acted: a role's agent, the developer, or a name Callboard cannot place. */
export type Actor = 'author' | 'reviewer' | 'worker' | 'you' | 'unknown';

/** Something that happened in the exchange. */
export interface Observed {
  at: string;
  actor: Actor;
  /** The agent's name, for an agent's event. */
  agent: string | null;
  /** r5, S3, Q3, R2, or the developer's command (verdict, cap, ...). */
  label: string;
  /** A noun phrase, from the developer's point of view: "round 5 by codex-reviewer (findings)", "your answer to Q3". */
  text: string;
  /** A round's number: rounds are placed by number, not by time. */
  round?: number;
  /**
   * For the developer's events: whether it settles a pause (an answer, a
   * verdict, a cap, a docs decision). Typing into a session, releasing it,
   * or closing the task does not say the exchange was waiting on you.
   */
  decides?: boolean;
}

/** A handoff Callboard sent, or a prompt the developer relayed, that carried a turn. */
export interface Carried {
  at: string;
  /** H4, or "relay". */
  label: string;
  text: string;
}

export interface Suggestion {
  mark: 'right' | 'wrong';
  reason: WrongReason | null;
  /** "right: round 5 by codex-reviewer (findings), 4 min later". */
  text: string;
}

export interface Evidence {
  /**
   * Whether the prediction can be judged yet: a later prediction replaced it,
   * or it ended the exchange. The current prediction of a running task waits.
   */
  judgeable: boolean;
  /** The first thing that happened after the prediction, before the next one. */
  next: Observed | null;
  /** How long after the prediction it happened: "4 min later". */
  after: string | null;
  carried: Carried | null;
  suggestion: Suggestion | null;
  /** When there is no suggestion: why, beginning "no suggestion: ". */
  none: string | null;
}

const ROLES = new Set(['author', 'reviewer', 'worker']);
const ENDS = new Set(['converged', 'finished']);

const ms = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

/** "4s later", "12 min later", "3 h later". */
export function laterBy(from: string, to: string): string {
  const s = Math.max(0, Math.round((ms(to) - ms(from)) / 1000));
  if (s < 120) return `${s}s later`;
  if (s < 7200) return `${Math.round(s / 60)} min later`;
  return `${Math.round(s / 3600)} h later`;
}

/** What was predicted, for the developer: the party with its role and profile, or the pause and why. */
export function predictedText(p: Predicted): string {
  if (p.next === 'waiting-on-yao') return `waiting on you: ${p.reason}`;
  if (p.next === 'converged') return `nobody: the review converged (${p.reason})`;
  if (p.next === 'finished') return `nobody: the worker finished (${p.reason})`;
  return `${p.agent ?? `the ${p.next}`} (${p.next}${p.profile ? `, profile ${p.profile}` : ''}): ${p.reason}`;
}

/**
 * The evidence for p. later is the prediction recorded after p, if any;
 * events are the task's events in any order; carried, the handoffs sent and
 * prompts relayed. Only what falls between p and later counts: a round
 * after p's rounds and up to later's, anything else after p's time and up to
 * later's.
 */
export function judge(p: Predicted, later: Predicted | null, events: Observed[], carried: Carried[] = []): Evidence {
  const ended = ENDS.has(p.next);
  if (!later && !ended) {
    return { judgeable: false, next: null, after: null, carried: null, suggestion: null, none: 'no suggestion: the predicted step has not happened yet' };
  }
  const from = ms(p.at);
  const to = later ? ms(later.at) : Infinity;
  const inWindow = (e: Observed) => e.round !== undefined
    ? e.round > p.rounds && (!later || e.round <= later.rounds)
    : ms(e.at) > from && ms(e.at) <= to;
  const next = events.filter(inWindow).map((e, i) => ({ e, i })).sort((a, b) => ms(a.e.at) - ms(b.e.at) || a.i - b.i)[0]?.e ?? null;
  const sent = carried.filter((c) => ms(c.at) >= from && ms(c.at) < to).sort((a, b) => ms(a.at) - ms(b.at))[0] ?? null;
  const base = { judgeable: true, next, after: next ? laterBy(p.at, next.at) : null, carried: sent };
  const say = (mark: 'right' | 'wrong', reason: WrongReason | null, why: string): Evidence => ({
    ...base, suggestion: { mark, reason, text: `${mark}${reason ? `, ${reason}` : ''}: ${why}` }, none: null,
  });
  const none = (why: string): Evidence => ({ ...base, suggestion: null, none: `no suggestion: ${why}` });
  const when = next ? `, ${base.after}` : '';

  if (!next) {
    if (ended && !later) return say('right', null, `nothing has happened in the exchange since it ${p.next === 'converged' ? 'converged' : 'finished'}`);
    return none(`nothing happened in the exchange before the next prediction, P${later!.id}, so it changed for another reason (${later!.reason})`);
  }
  if (next.actor === 'unknown') return none(`the next event was ${next.text}${when}, from a session Callboard cannot place`);

  if (p.next === 'waiting-on-yao') {
    if (next.actor === 'you') return say('right', null, `the next event was ${next.text}${when}`);
    return say('wrong', 'wrong-role', `the exchange was not waiting on you: the next event was ${next.text}${when}`);
  }
  if (ended) {
    if (next.actor === 'you') return say('right', null, `the next event was ${next.text}${when}`);
    return none(`the next event was ${next.text}${when}; decide whether the exchange had really ended`);
  }
  if (!ROLES.has(p.next)) return none(`Callboard does not judge a "${p.next}" prediction`);

  // An agent was predicted.
  if (next.actor === 'you') {
    if (next.decides) return say('wrong', 'missed-pause', `the next event was ${next.text}${when}`);
    return none(`the next event was ${next.text}${when}; decide whether the exchange was waiting on you`);
  }
  if (next.actor !== p.next) return say('wrong', 'wrong-role', `the next event was ${next.text}${when}, not ${p.agent ?? `the ${p.next}`}`);
  if (p.agent && next.agent && next.agent !== p.agent) {
    return none(`the next event was ${next.text}${when}: the ${p.next}, but ${next.agent}, not ${p.agent}; decide whether that was the same party under another account`);
  }
  return say('right', null, `${next.text}${when}`);
}
