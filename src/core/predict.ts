// Decides whose turn it is on one task from the thread, the role assignment,
// and the explicit signals Callboard holds. Pure: no I/O.
import type { Round } from './thread.ts';
import { DEFAULT_MAX_ROUNDS } from './prefs.ts';

export interface Assigned {
  participantId: string;
  agentName: string;
  profile: string;
  harness: string;
  /** Another session of the task has the same agent name, so text names this one's role too. */
  shared?: boolean;
}

export interface SubmissionRef {
  id: number;
  revision: string;
  commit: string;
  roundsBefore: number;
  /** Submitted as a plan (submit --plan); left out, it is not one. */
  plan?: boolean;
  /** Set when Callboard's own check accepted the commit in place of a review (src/carry.ts). Whether it still counts is settleCarries' to say. */
  carry?: CarryRef | null;
}

/** journal: the commit closes the branch's journal entries. notes: it takes the editor's notes of a converged docs round. rebase: a task of a stack stands on another commit, its own changes the same. */
export type CarryKind = 'journal' | 'notes' | 'rebase';

/** A commit Callboard accepted by its own check: the converged round whose verdict carries over to it, and the commit that stood before: its parent, or for a rebase the old head. */
export interface CarryRef {
  kind: CarryKind;
  round: number;
  from: string;
}

/** An accepted convergence: the reviewer's round, the commit it stands on now, and the accepted submissions that carried it there from the round's own commit. */
export interface Convergence {
  round: Round;
  commit: string;
  carried: SubmissionRef[];
}

/** A worker's report (callboard done) that a reopen has not superseded. */
export interface ReportRef {
  id: number;
  at: string;
  /** done: the chore is done; no-go: the worker could not do it. */
  outcome: ReportOutcome;
}

export const REPORT_OUTCOMES = ['done', 'no-go'] as const;
export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];

export function isReportOutcome(s: string): s is ReportOutcome {
  return (REPORT_OUTCOMES as readonly string[]).includes(s);
}

/**
 * A failed docs check that stands between the editor's converged round and
 * the task converging (see docsBlocks in src/docs.ts). returnTo is the role
 * the developer sent it back to; null while the developer has not decided.
 */
export interface DocsBlock {
  kind: 'behavior-change' | 'skills';
  subject: string;
  reason: string;
  detail: string;
  returnTo: 'author' | 'reviewer' | null;
  note: string | null;
}

export interface PredictInput {
  /** A solo task: one worker, no review. Its shape follows from its planned roles. */
  solo?: boolean;
  worker?: Assigned | null;
  report?: ReportRef | null;
  rounds: Round[];
  author: Assigned | null;
  reviewer: Assigned | null;
  /** Latest explicit author submission, if any. */
  submission: SubmissionRef | null;
  /** Every submission for the task, oldest first; defaults to the latest alone. */
  submissions?: SubmissionRef[];
  /** Open human questions on this task. */
  openQuestions: { id: number; text: string }[];
  /**
   * Reviewer rounds without convergence before the task is held: the task's
   * own cap, else review.max-rounds, as the caller resolved them. Defaults
   * to that preference's default.
   */
  cap?: number;
  /**
   * Whether any session has started for this task: a launch was ever
   * requested for one of its participants, or one is an external session.
   * A task whose assigned participants are all planned and none started is
   * planned, not working. Callers that do not say are treated as started.
   */
  started?: boolean;
  /** A docs task's failed checks at the editor's converged round. */
  docs?: DocsBlock[];
}

export type HoldWhy =
  | 'question'
  | 'no-verdict'
  | 'signature-mismatch'
  | 'round-cap'
  | 'missing-role'
  | 'after-convergence'
  | 'docs-check';

interface TurnFields {
  /** Event that makes it this participant's turn; null while the author works unprompted. */
  trigger: string | null;
  /** For catch-up: the commit the converged round covers (the one it names, else the one handed); its tip is where the catch-up goes. */
  reviewed?: string;
  /**
   * catch-up: a converged round signed after the branch moved past the commit under review.
   * implement: the review converged on a plan, which the author now implements.
   */
  kind: 'first-review' | 're-review' | 'findings' | 'catch-up' | 'docs-return' | 'implement' | null;
  /** docs-return: the failed checks the developer sent back to this role. */
  docs?: DocsBlock[];
  target: Assigned | null;
  round: Round | null;
  /** The submission under review, when it is what made it this turn. */
  submission: SubmissionRef | null;
  /** A request for review: every submission no reviewer round has covered, oldest first. Their notes and inputs go with the request. */
  covers?: SubmissionRef[];
  /** A request for review: the reviewer's last round was on a plan, and what it reviews now implements it. */
  implementsPlan?: boolean;
  reason: string;
}

export type Turn = (TurnFields & { next: 'author' }) | (TurnFields & { next: 'reviewer' }) | (TurnFields & { next: 'worker' });

export type Prediction =
  | Turn
  | ({ next: 'converged'; reason: string } & Convergence)
  | { next: 'finished'; report: ReportRef; reason: string }
  | { next: 'waiting-on-yao'; why: HoldWhy; round: Round | null; reason: string }
  /** No roles planned and nothing happened yet: the task waits its turn. */
  | { next: 'queued'; reason: string }
  /** Roles planned, no session started, nothing happened yet. */
  | { next: 'planned'; reason: string };

/** A task that has not started: queued (no roles) or planned (roles, no session). */
export function isNotStarted(p: Prediction): p is Extract<Prediction, { next: 'queued' | 'planned' }> {
  return p.next === 'queued' || p.next === 'planned';
}

/** Some participant has the turn: an author, a reviewer, or a solo task's worker. */
export function isTurn(p: Prediction): p is Turn {
  return p.next === 'author' || p.next === 'reviewer' || p.next === 'worker';
}

/** The branch's tip when a round was signed: the tip it records beside a named commit, else its commit. */
export function tipOf(r: Round): string {
  return r.tip ?? r.commit;
}

function hold(why: HoldWhy, round: Round | null, reason: string): Prediction {
  return { next: 'waiting-on-yao', why, round, reason };
}

/** Checks a round's signature against the assignment for its claimed role. */
export function signatureProblem(r: Round, author: Assigned | null, reviewer: Assigned | null): string | null {
  if (r.role !== 'author' && r.role !== 'reviewer') return `round ${r.n} has unknown role "${r.role}"`;
  const expected = r.role === 'author' ? author : reviewer;
  if (!expected) return `round ${r.n} is signed as ${r.role} but no ${r.role} is assigned`;
  if (r.agent !== expected.agentName) {
    const other = r.role === 'author' ? reviewer : author;
    const swapped = other && other.agentName === r.agent ? ` (${r.agent} is assigned as ${r.role === 'author' ? 'reviewer' : 'author'})` : '';
    return `round ${r.n} is signed by ${r.agent} as ${r.role}, but the assigned ${r.role} is ${expected.agentName}${swapped}`;
  }
  return null;
}

/** What could have been handed to a reviewer for one of its rounds: a commit, its place in the history, and how many submissions had been made by then. */
interface Handed { at: number; commit: string; submissions: number }

/**
 * What could have been handed to the reviewer for round `last` since its own
 * previous round, earliest first: that round's tip if it asked for a
 * catch-up, each author round after it (unless it was an accepted
 * convergence, after which only a submission reopens review), and each
 * submission.
 */
function handedFor(rounds: Round[], submissions: SubmissionRef[], last: Round): Handed[] {
  const i = rounds.indexOf(last);
  let j = i - 1;
  while (j >= 0 && rounds[j]!.role !== 'reviewer') j--;
  const prev = j >= 0 ? rounds[j]! : null;
  const prevAccepted = prev ? acceptedConvergence(rounds, submissions, prev) : false;
  // Each with its place in the history: a round at index k sits at k; a
  // submission made when m rounds existed sits just before index m.
  const madeBy = (k: number) => submissions.filter((s) => s.roundsBefore <= k).length;
  const out: Handed[] = [];
  if (prev && prev.verdict === 'converged' && !prevAccepted) out.push({ at: j, commit: tipOf(prev), submissions: madeBy(j) });
  if (prev && !prevAccepted) {
    for (let k = j + 1; k < i; k++) if (rounds[k]!.role === 'author') out.push({ at: k, commit: rounds[k]!.commit, submissions: madeBy(k) });
  }
  submissions.forEach((s, n) => {
    if (s.roundsBefore > j && s.roundsBefore <= i) out.push({ at: s.roundsBefore - 0.5, commit: s.commit, submissions: n + 1 });
  });
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The commit a reviewer round covers at least: the earliest that could have
 * been handed to the reviewer (handedFor). A round that names no commit is
 * stamped with the branch tip when it is signed, so a catch-up from this
 * commit to that tip covers every commit nobody reviewed, whichever
 * candidate was reviewed.
 */
function handedCommit(rounds: Round[], submissions: SubmissionRef[], last: Round): string | null {
  const first = handedFor(rounds, submissions, last)[0];
  if (first) return first.commit;
  const i = rounds.indexOf(last);
  return i > 0 ? tipOf(rounds[i - 1]!) : null;
}

/**
 * The commit a reviewer round reviewed: the one it names (--commit, bridge
 * format 4), which it is taken at its word for; else the commit it was
 * handed, since the bridge stamped it with the branch's tip.
 */
function reviewedCommit(rounds: Round[], submissions: SubmissionRef[], r: Round): string | null {
  return r.tip !== undefined ? r.commit : handedCommit(rounds, submissions, r);
}

/** A converged verdict counts only if no commit after the reviewed one went unreviewed: the branch was still there when the round was signed. */
function acceptedConvergence(rounds: Round[], submissions: SubmissionRef[], r: Round): boolean {
  if (r.role !== 'reviewer' || r.verdict !== 'converged') return false;
  const reviewed = reviewedCommit(rounds, submissions, r);
  return reviewed === null || reviewed === tipOf(r);
}

/** A review request the reviewer was sent: its trigger, the commit it asked about, and when (ISO). */
export interface SentRequest {
  trigger: string;
  commit: string | null;
  at: string;
}

/** A round as planVerdicts reads it; seenAt: when Callboard first read it (ISO), left out for one it has not recorded yet. */
export interface SeenRound extends Pick<Round, 'n' | 'role' | 'verdict' | 'commit' | 'tip'> {
  seenAt?: string;
}

/**
 * The submissions that belong after a verdict signed after them: each one's
 * ID, with the index of that reviewer round. The author may submit the
 * implementation at the very commit the reviewer was already asked to review
 * as a plan. The verdict then names the same commit either way, and only the
 * request it answers, the last one sent before it, says that it is the
 * plan's. When such a round converges, the implementation has had no review,
 * so it counts as submitted after the round. Findings need nothing: the
 * author answers them, and the next request covers the submission.
 */
export function planVerdicts(rounds: readonly SeenRound[], submissions: readonly SubmissionRef[], sent: readonly SentRequest[]): Map<number, number> {
  const out = new Map<number, number>();
  let prev = -1;
  rounds.forEach((r, i) => {
    if (r.role !== 'reviewer') return;
    const since = submissions.filter((s) => s.roundsBefore > prev && s.roundsBefore <= i);
    prev = i;
    const latest = since.at(-1);
    if (r.verdict !== 'converged' || !latest || latest.plan || latest.commit !== r.commit) return;
    const asked = sent.filter((x) => r.seenAt === undefined || x.at < r.seenAt).reduce<SentRequest | null>((a, b) => (a && a.at > b.at ? a : b), null);
    // Callboard sent no request (delivery is off, say), or not of this commit: the thread is all there is to go by.
    if (!asked || asked.commit !== r.commit) return;
    const told = (s: SubmissionRef): boolean => {
      const [kind, n] = asked.trigger.split(':');
      return kind === 'submission' ? Number(n) >= s.id : Number(n) > (rounds[s.roundsBefore - 1]?.n ?? 0);
    };
    if (told(latest) || !submissions.findLast((s) => s.roundsBefore <= i && told(s))?.plan) return;
    for (const s of since) if (!told(s)) out.set(s.id, i);
  });
  return out;
}

/**
 * The submissions whose note the reviewer had not been sent when it
 * converged on their commit: each one's ID, with the index of that round. The
 * author submitted them at the commit already under review, after the request
 * for it went out. They count as submitted after the round, with any made
 * after them, so the reviewer gets them with one more request. Findings need nothing: the next request
 * covers them. told: whether a request sent before then (ISO; left out, any)
 * carried the note, or there is none. A round that needs a catch-up needs
 * nothing either: that request covers them.
 */
export function lateNotes(rounds: readonly SeenRound[], submissions: readonly SubmissionRef[], sent: readonly SentRequest[], told: (s: SubmissionRef, before: string | undefined) => boolean): Map<number, number> {
  const out = new Map<number, number>();
  let prev = -1;
  rounds.forEach((r, i) => {
    if (r.role !== 'reviewer') return;
    const since = submissions.filter((s) => s.roundsBefore > prev && s.roundsBefore <= i);
    prev = i;
    if (r.verdict !== 'converged' || (r.tip !== undefined && r.tip !== r.commit)) return;
    // Callboard sent no request of this commit (delivery is off, say): it cannot tell what the reviewer was shown.
    if (!sent.some((x) => x.commit === r.commit && (r.seenAt === undefined || x.at < r.seenAt))) return;
    // The latest submissions at that commit, from the first whose note the reviewer was not sent: what came after it goes with it, since the latest says what is asked.
    const last = since.slice(since.findLastIndex((s) => s.commit !== r.commit || !!s.carry) + 1);
    const first = last.findIndex((s) => !told(s, r.seenAt));
    if (first >= 0) for (const s of last.slice(first)) out.set(s.id, i);
  });
  return out;
}

/** Whether the round at index i reviewed a plan: the latest submission made before it was one. An author's answer to findings on a plan is still the plan. */
function reviewedPlan(submissions: SubmissionRef[], i: number): boolean {
  return submissions.filter((s) => s.roundsBefore <= i).at(-1)?.plan === true;
}

/** How many review rounds had findings on the implementation, a plan's own review left out. */
export function findingRounds(rounds: Round[], submissions: SubmissionRef[]): number {
  return rounds.filter((r, i) => r.role === 'reviewer' && r.verdict === 'findings' && !reviewedPlan(submissions, i)).length;
}

/**
 * Whether the next review is the first of its work: no reviewer round yet, or
 * none since the review converged on the plan that the work implements.
 */
function isFirstReview(rounds: Round[], submissions: SubmissionRef[]): boolean {
  const plan = rounds.findLastIndex((r, i) => reviewedPlan(submissions, i) && acceptedConvergence(rounds, submissions, r));
  return !rounds.slice(plan + 1).some((r) => r.role === 'reviewer');
}

/**
 * How many of the submissions, oldest first, the reviewer's rounds have
 * covered. A round covers those made up to the commit it names, or, when it
 * names none that was handed, up to the earliest handed: a submission it may
 * not have seen is not covered, so a request rather repeats one than loses
 * it. An accepted convergence covers every submission before it.
 */
function coveredSubmissions(rounds: Round[], submissions: SubmissionRef[]): number {
  let n = 0;
  rounds.forEach((r, i) => {
    if (r.role !== 'reviewer') return;
    if (acceptedConvergence(rounds, submissions, r)) {
      n = Math.max(n, submissions.filter((s) => s.roundsBefore <= i).length);
      return;
    }
    const handed = handedFor(rounds, submissions, r);
    const named = r.tip !== undefined ? handed.find((h) => h.commit === r.commit) : undefined;
    n = Math.max(n, (named ?? handed[0])?.submissions ?? 0);
  });
  return n;
}

/** Whether a submission made after the last round says otherwise than the ones before it whether the work is a plan. */
function planChangedSince(rounds: Round[], submissions: SubmissionRef[]): boolean {
  const before = submissions.filter((s) => s.roundsBefore < rounds.length).at(-1);
  return !!before && submissions.some((s) => s.roundsBefore >= rounds.length && !!s.plan !== !!before.plan);
}

/** What a request for review says of the author's submissions. */
function requestContext(rounds: Round[], submissions: SubmissionRef[]): Pick<TurnFields, 'covers' | 'implementsPlan'> {
  const n = coveredSubmissions(rounds, submissions);
  const covers = submissions.slice(n);
  // The reviewer's last round was on the plan, and the latest submission since is its implementation.
  const implementsPlan = submissions[n - 1]?.plan === true && covers.length > 0 && !covers.at(-1)!.plan;
  return { covers, implementsPlan };
}

/**
 * Tells the submissions that carried a convergence over from the ones a
 * reviewer has to see. A carry counts only while what it was accepted on
 * holds: its round is the last one before it, an accepted convergence, and
 * not of a plan; nothing was submitted for review in between; and it was
 * made from the commit the convergence stood on. Any other submission is ordinary.
 * The rest of the exchange is judged on the ordinary ones alone: a carried
 * one asks nobody for anything.
 */
export function settleCarries(rounds: Round[], submissions: SubmissionRef[]): { ordinary: SubmissionRef[]; carried: Map<number, SubmissionRef[]> } {
  const ordinary: SubmissionRef[] = [];
  const carried = new Map<number, SubmissionRef[]>();
  for (const s of submissions) {
    const i = s.carry ? rounds.findIndex((r) => r.n === s.carry!.round) : -1;
    const r = rounds[i];
    const before = r ? carried.get(r.n) ?? [] : [];
    const holds = r !== undefined && s.roundsBefore === i + 1
      && s.carry!.from === (before.at(-1)?.commit ?? r.commit)
      && !ordinary.some((o) => o.roundsBefore > i)
      && acceptedConvergence(rounds, ordinary, r) && !reviewedPlan(ordinary, i);
    if (holds) carried.set(r.n, [...before, s]);
    else ordinary.push(s);
  }
  return { ordinary, carried };
}

/**
 * The commit the latest accepted convergence of an implementation stands on,
 * whatever was submitted since: what another task may build on. Null while
 * there is none.
 */
export function lastConvergence(rounds: Round[], submitted: SubmissionRef[]): string | null {
  const { ordinary, carried } = settleCarries(rounds, submitted);
  const r = rounds.findLast((x, i) => acceptedConvergence(rounds, ordinary, x) && !reviewedPlan(ordinary, i));
  return r ? carried.get(r.n)?.at(-1)?.commit ?? r.commit : null;
}

/** What a carried commit did, in words: "the journal close 6f7a8b9c0d". */
export const carriedAs = (s: SubmissionRef): string => `the ${s.carry?.kind === 'notes' ? "commit taking the editor's notes" : s.carry?.kind === 'rebase' ? 'rebase' : 'journal close'} ${short(s.commit)}`;

/** How a convergence came to stand on a commit no reviewer saw, or '' when it stands on the reviewer's own. */
export function carriedWords(c: Pick<Convergence, 'carried'>): string {
  if (!c.carried.length) return '';
  return `; ${c.carried.map(carriedAs).join(' and ')} ${c.carried.length > 1 ? 'were' : 'was'} checked by Callboard, not by a reviewer`;
}

/** Reviewer rounds since the last accepted convergence: the rounds the cap counts. */
export function unconvergedReviewerRounds(rounds: Round[], submissions: SubmissionRef[]): number {
  let n = 0;
  for (const r of rounds) {
    if (r.role !== 'reviewer') continue;
    n = acceptedConvergence(rounds, submissions, r) ? 0 : n + 1;
  }
  return n;
}

/**
 * The rounds of the exchange that ends with round `last`: every round after
 * the latest accepted convergence before it. A task reopened by a new
 * submission after converging starts a new exchange.
 */
export function exchangeRounds(rounds: Round[], submissions: SubmissionRef[], last: Round): Round[] {
  const end = rounds.findIndex((r) => r.n === last.n);
  let start = 0;
  for (let k = 0; k < end; k++) if (acceptedConvergence(rounds, submissions, rounds[k]!)) start = k + 1;
  return rounds.slice(start, end + 1);
}

/**
 * Where the exchange under way starts: the index of its first round, and so
 * the thread length its submissions were made at or after. It begins after
 * the latest accepted convergence, unless that convergence ends the thread
 * and no submission has reopened it, in which case that converged exchange
 * is the one under way.
 */
export function currentExchangeStart(rounds: Round[], submissions: SubmissionRef[]): number {
  const accepted = rounds.map((r, i) => (acceptedConvergence(rounds, submissions, r) ? i : -1)).filter((i) => i >= 0);
  const last = accepted.at(-1);
  if (last === undefined) return 0;
  const reopened = submissions.some((s) => s.roundsBefore > last) || last < rounds.length - 1;
  if (reopened) return last + 1;
  const prev = accepted.at(-2);
  return prev === undefined ? 0 : prev + 1;
}

const short = (sha: string) => sha.slice(0, 10);

/**
 * A solo task: the worker is working until it signals done (finished, with
 * the outcome done or no-go) or asks the developer (held on the question).
 * There is no review and no thread.
 */
function predictSolo(input: PredictInput): Prediction {
  if (input.openQuestions.length > 0) {
    const q = input.openQuestions[0]!;
    return hold('question', null, `question Q${q.id} is open: ${q.text}`);
  }
  if (!input.report && input.worker && input.started === false) return { next: 'planned', reason: 'the worker is planned and no session has started' };
  if (input.report) {
    const how = input.report.outcome === 'no-go' ? 'reported no-go' : 'signalled done';
    return { next: 'finished', report: input.report, reason: `the worker ${how} with report R${input.report.id}` };
  }
  if (!input.worker) return hold('missing-role', null, 'no worker is assigned to do the chore');
  return {
    next: 'worker',
    trigger: null,
    kind: null,
    target: input.worker,
    round: null,
    submission: null,
    reason: 'no report yet; the worker is working',
  };
}

export function predict(input: PredictInput): Prediction {
  if (input.solo) return predictSolo(input);
  const { rounds, author, reviewer } = input;
  // A submission that carried a convergence over is no part of the exchange.
  const { ordinary: submissions, carried } = settleCarries(rounds, input.submissions ?? (input.submission ? [input.submission] : []));
  const submission = submissions.at(-1) ?? null;
  // Nothing has happened on the task yet: it waits its turn, and nobody
  // needs to decide anything. A role missing after the task started (a
  // submission with no reviewer, say) is still a hold, below.
  if (rounds.length === 0 && !submission && input.openQuestions.length === 0) {
    if (!author && !reviewer) return { next: 'queued', reason: 'no roles are planned and nothing has happened yet' };
    if (input.started === false) return { next: 'planned', reason: 'its roles are planned and no session has started' };
  }
  const cap = input.cap ?? DEFAULT_MAX_ROUNDS;
  const last = rounds.length > 0 ? rounds[rounds.length - 1]! : null;
  // The cap holds every reviewer turn until the developer raises it, whatever
  // the author does after the capped round.
  const unconverged = unconvergedReviewerRounds(rounds, submissions);
  const capped = unconverged >= cap
    ? hold('round-cap', last, `${unconverged} reviewer rounds without convergence (cap ${cap})`)
    : null;

  if (input.openQuestions.length > 0) {
    const q = input.openQuestions[0]!;
    return hold('question', last, `question Q${q.id} is open: ${q.text}`);
  }

  // A submission newer than every round is the latest event.
  const submissionIsLatest = submission !== null && submission.roundsBefore >= rounds.length;

  if (!last || (submissionIsLatest && last.role !== 'author')) {
    if (!submission || !submissionIsLatest) {
      if (!author) return hold('missing-role', last, 'no author is assigned to write and submit the first revision');
      return {
        next: 'author',
        trigger: null,
        kind: null,
        target: author,
        round: null,
        submission: null,
        reason: 'no submission yet; the author is working',
      };
    }
    // A new explicit submission after a reviewer round (even a converged one)
    // asks for review of that revision.
    if (!reviewer) return hold('missing-role', last, `revision ${submitted(submission)} is submitted but no reviewer is assigned`);
    if (capped) return capped;
    const first = isFirstReview(rounds, submissions);
    return {
      next: 'reviewer',
      trigger: `submission:${submission.id}`,
      kind: first ? 'first-review' : 're-review',
      target: reviewer,
      round: null,
      submission,
      ...requestContext(rounds, submissions),
      reason: `author submitted ${submitted(submission)} for review`,
    };
  }

  const problem = signatureProblem(last, author, reviewer);
  if (problem) return hold('signature-mismatch', last, problem);

  if (last.role === 'reviewer') {
    if (last.verdict === null) {
      return hold('no-verdict', last, `reviewer round ${last.n} has no verdict field; Callboard cannot tell whether it is empty`);
    }
    if (last.verdict === 'converged') {
      const handed = reviewedCommit(rounds, submissions, last);
      const tip = tipOf(last);
      if (handed && handed !== tip) {
        if (!reviewer) return hold('missing-role', last, `reviewer round ${last.n} needs a follow-up review but no reviewer is assigned`);
        if (capped) return capped;
        return {
          next: 'reviewer',
          trigger: `round:${last.n}:catch-up`,
          kind: 'catch-up',
          target: reviewer,
          round: last,
          submission: null,
          ...requestContext(rounds, submissions),
          reviewed: handed,
          reason: `reviewer round ${last.n} converged on ${short(handed)}, but the branch was at ${short(tip)} when it was signed; the newer commits need review`,
        };
      }
      const blocks = input.docs ?? [];
      const undecided = blocks.filter((b) => !b.returnTo);
      if (undecided.length) {
        return hold('docs-check', last, `reviewer round ${last.n} converged, but ${undecided.map((b) => b.reason).join('; ')}`);
      }
      for (const role of ['author', 'reviewer'] as const) {
        const back = blocks.filter((b) => b.returnTo === role);
        const target = role === 'author' ? author : reviewer;
        if (!back.length) continue;
        if (!target) return hold('missing-role', last, `the developer sent ${back[0]!.kind} back to the ${role}, but none is assigned`);
        return {
          next: role,
          trigger: `docs-return:${back.map((b) => `${b.kind}:${b.subject}`).join(',')}`,
          kind: 'docs-return',
          target,
          round: last,
          submission: null,
          docs: back,
          reason: `the developer sent back ${back.map((b) => (b.kind === 'behavior-change' ? `the behavior changes in ${short(b.subject)}` : `${b.subject.replace(':', ' ')}, which misses a skill`)).join(' and ')}`,
        } as Turn;
      }
      if (reviewedPlan(submissions, rounds.length - 1)) {
        if (!author) return hold('missing-role', last, `reviewer round ${last.n} converged on a plan, but no author is assigned to implement it`);
        return {
          next: 'author',
          trigger: `round:${last.n}:implement`,
          kind: 'implement',
          target: author,
          round: last,
          submission: null,
          reason: `reviewer round ${last.n} converged on the plan at ${short(tip)}; the author implements it`,
        };
      }
      const over = carried.get(last.n) ?? [];
      return {
        next: 'converged', round: last, commit: over.at(-1)?.commit ?? last.commit, carried: over,
        reason: `reviewer round ${last.n} has verdict converged${carriedWords({ carried: over })}`,
      };
    }
    if (capped) return capped;
    if (!author) return hold('missing-role', last, `reviewer round ${last.n} needs an author but none is assigned`);
    return {
      next: 'author',
      trigger: `round:${last.n}`,
      kind: 'findings',
      target: author,
      round: last,
      submission: null,
      reason: `reviewer round ${last.n} has findings`,
    };
  }

  // Last round is the author's.
  const convergedBefore = [...rounds].reverse().find((r) => r.role === 'reviewer');
  const reopens = !!convergedBefore && acceptedConvergence(rounds, submissions, convergedBefore);
  const first = isFirstReview(rounds, submissions);
  const context = requestContext(rounds, submissions);
  // The first review, and one after a convergence, need a submission. One no review has covered still counts after the
  // author signs a round on its commit, as to pass a remark on; a round on another commit is of work nobody submitted.
  const uncovered = first || reopens ? context.covers?.at(-1) : undefined;
  const standing = uncovered?.commit === last.commit ? uncovered : null;
  if (reopens && !submissionIsLatest && !standing) {
    return hold('after-convergence', last, `author round ${last.n} follows convergence in round ${convergedBefore!.n}; submit a new revision to reopen review`);
  }
  if (!reviewer) return hold('missing-role', last, `author round ${last.n} needs a reviewer but none is assigned`);
  if (capped) return capped;
  // A submission after the author's round is a newer event with its own
  // trigger when it asks for another review: of a different commit, or of the
  // implementation where the round's was of the plan (or the reverse).
  // Otherwise the same commit stays with the round.
  if (submission && submissionIsLatest && (submission.commit !== last.commit || planChangedSince(rounds, submissions))) {
    return {
      next: 'reviewer',
      trigger: `submission:${submission.id}`,
      kind: first ? 'first-review' : 're-review',
      target: reviewer,
      round: last,
      submission,
      ...context,
      reason: `author submitted ${submitted(submission)} for review after round ${last.n}`,
    };
  }
  return {
    next: 'reviewer',
    trigger: `round:${last.n}`,
    kind: first ? 'first-review' : 're-review',
    target: reviewer,
    round: last,
    submission: submissionIsLatest ? submission : standing,
    ...context,
    reason: standing && !submissionIsLatest ? `author submitted ${submitted(standing)} for review, then signed round ${last.n} on it` : `author round ${last.n} answers the review`,
  };
}

/** Short stable key: a prediction is re-recorded only when this changes. */
/**
 * A submission as a reason names it: the commit it resolved to, short, with
 * the revision as typed in parentheses when that was not the commit itself
 * ("3f2a9c1e07 (HEAD)").
 */
export function submitted(s: SubmissionRef): string {
  const short = s.commit.slice(0, 10);
  const typed = s.revision.trim();
  const isCommit = /^[0-9a-f]{4,}$/i.test(typed) && s.commit.startsWith(typed.toLowerCase());
  return !typed || isCommit ? short : `${short} (${typed})`;
}

export function predictionKey(p: Prediction): string {
  if (isTurn(p)) return `${p.next}|${p.trigger ?? 'working'}|${p.target?.agentName ?? '-'}|${p.target?.profile ?? '-'}`;
  if (p.next === 'converged') return `converged|${p.round.n}${p.carried.map((s) => `|S${s.id}`).join('')}`;
  if (p.next === 'finished') return `finished|R${p.report.id}`;
  if (isNotStarted(p)) return p.next;
  return `yao|${p.why}|${p.round?.n ?? 0}`;
}
