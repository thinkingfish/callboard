// The event-sequence generator for the pure-core checks (deterministic
// simulation, step 1). It enumerates every sequence of thread and task events
// on one pair task, up to a bound, and keeps a small model of the task that
// each event changes. A node of the enumeration is one sequence and the task
// as it stands after it; every prefix of a sequence is a node too.
//
// The model holds what Callboard reads to predict a turn: the review thread
// (rounds, each signed at the branch tip), the submissions table, open
// questions, verdicts the developer set, the reviewer-round cap, and whether a
// session has started. It also holds typed-prompt holds, which predict does
// not read. Commits are numbered: the branch tip starts at commit 1.
//
// Sequences Callboard and the bridge cannot produce are skipped. Each rule is
// one entry in SKIP_RULES, and `allowed` names the rule that refuses an event.
import type { Assigned, PredictInput, SubmissionRef } from '../../src/core/predict.ts';
import type { Round, Verdict } from '../../src/core/thread.ts';
import { DEFAULT_MAX_ROUNDS } from '../../src/core/prefs.ts';

export type RoleName = 'author' | 'reviewer';

export type Ev =
  /** The developer starts the task's sessions (callboard start). */
  | { kind: 'start' }
  /** The author commits; the branch tip moves. */
  | { kind: 'commit' }
  /** callboard submit of the branch tip, with or without --input files, or as a plan (--plan). */
  | { kind: 'submit'; inputs: boolean; plan?: true }
  /** The author rebases (the tip moves to a new commit) and submits it with --rebase-of. */
  | { kind: 'rebase' }
  /** git review-note --role author, signed at the branch tip. */
  | { kind: 'author-round' }
  /**
   * git review-note --role reviewer, with --verdict converged or findings, or
   * none. named: with --commit naming the latest submission's commit (the
   * branch tip when none), the commit its request named, while the tip may
   * have moved past it (callboard.114).
   */
  | { kind: 'review'; verdict: Verdict | null; named?: true }
  /** callboard verdict: the developer sets the verdict of the latest round, which carries none. */
  | { kind: 'verdict'; verdict: Verdict }
  /** callboard ask from a session. */
  | { kind: 'ask' }
  /** callboard answer of the oldest open question. */
  | { kind: 'answer' }
  /** Someone types into a role's session: delivery to it is held. */
  | { kind: 'typed'; role: RoleName }
  /** callboard release of that hold. */
  | { kind: 'release'; role: RoleName }
  /** callboard cap: the developer raises or lowers the reviewer-round cap by one. */
  | { kind: 'cap'; delta: 1 | -1 };

/** Every event the generator tries at each step, in a fixed order. */
export const ALPHABET: readonly Ev[] = [
  { kind: 'start' },
  { kind: 'commit' },
  { kind: 'submit', inputs: false },
  { kind: 'submit', inputs: true },
  { kind: 'submit', inputs: false, plan: true },
  { kind: 'rebase' },
  { kind: 'author-round' },
  { kind: 'review', verdict: 'converged' },
  { kind: 'review', verdict: 'findings' },
  { kind: 'review', verdict: null },
  { kind: 'review', verdict: 'converged', named: true },
  { kind: 'verdict', verdict: 'converged' },
  { kind: 'verdict', verdict: 'findings' },
  { kind: 'ask' },
  { kind: 'answer' },
  { kind: 'typed', role: 'author' },
  { kind: 'typed', role: 'reviewer' },
  { kind: 'release', role: 'author' },
  { kind: 'release', role: 'reviewer' },
  { kind: 'cap', delta: 1 },
  { kind: 'cap', delta: -1 },
];

/** Short names for sequences in reports, such as "start submit review:findings". */
export function evName(e: Ev): string {
  switch (e.kind) {
    case 'submit': return e.plan ? 'submit+plan' : e.inputs ? 'submit+inputs' : 'submit';
    case 'review': return `review:${e.verdict ?? 'none'}${e.named ? '@named' : ''}`;
    case 'verdict': return `verdict:${e.verdict}`;
    case 'typed':
    case 'release': return `${e.kind}:${e.role}`;
    case 'cap': return e.delta > 0 ? 'cap+1' : 'cap-1';
    default: return e.kind;
  }
}

export function seqName(seq: readonly Ev[]): string {
  return seq.length ? seq.map(evName).join(' ') : '(no events)';
}

/** Which roles the task has and its starting cap. The pair template has both roles. */
export interface Config {
  name: string;
  author: boolean;
  reviewer: boolean;
  /** The task's cap; undefined is the default of review.max-rounds (DEFAULT_MAX_ROUNDS). */
  cap?: number;
}

export const CONFIGS: readonly Config[] = [
  // A low cap, so the cap is reached within a short sequence.
  { name: 'pair, cap 2', author: true, reviewer: true, cap: 2 },
  { name: 'pair, default cap', author: true, reviewer: true },
  { name: 'author only', author: true, reviewer: false, cap: 2 },
  { name: 'reviewer only', author: false, reviewer: true, cap: 2 },
];

export const AUTHOR: Assigned = Object.freeze({ participantId: 't.author', agentName: 'claude-author', profile: '/p/claude', harness: 'claude' });
export const REVIEWER: Assigned = Object.freeze({ participantId: 't.reviewer', agentName: 'codex-reviewer', profile: '/p/codex', harness: 'codex' });

/** Commit n as a 40-digit hex sha whose first ten digits differ from every other's. */
export function sha(n: number): string {
  return n.toString(16).padStart(2, '0').repeat(20);
}

export interface Submission extends SubmissionRef {
  inputs: boolean;
  rebaseOf: string | null;
}

export interface World {
  config: Config;
  started: boolean;
  /** The branch tip, as a commit number. */
  head: number;
  /** The thread as the bridge wrote it: each round with its own verdict, or none. */
  rounds: readonly Round[];
  /** Verdicts the developer set (callboard verdict), by round number. */
  overrides: Readonly<Record<number, Verdict>>;
  submissions: readonly Submission[];
  questions: readonly { id: number; text: string; open: boolean }[];
  cap: number | undefined;
  typed: Readonly<Record<RoleName, boolean>>;
}

export function initial(config: Config): World {
  return {
    config,
    started: false,
    head: 1,
    rounds: [],
    overrides: {},
    submissions: [],
    questions: [],
    cap: config.cap,
    typed: { author: false, reviewer: false },
  };
}

/**
 * The rules for skipping a sequence. Each names what makes the event
 * impossible, or (marked "no-op") an event that changes nothing Callboard
 * records, so the sequence equals a shorter one already enumerated.
 */
export const SKIP_RULES = {
  'start-once': 'The developer starts a task once; a second callboard start of a running task launches nothing.',
  'not-started': 'Only callboard start and callboard cap act before the task starts: every other event comes from a session, and none runs yet.',
  'no-session': 'A round, a commit, a submission, or a typed prompt comes from a session of that role; a role with no participant has no session. callboard ask needs some session.',
  'no-question': 'callboard answer needs an open question.',
  'verdict-target': 'callboard verdict sets the verdict of the latest round when it is a reviewer round without one of its own; the CLI refuses a round that carries its own. Older rounds are out of the model.',
  'verdict-same': 'No-op: setting the verdict a round already has from the developer records nothing.',
  'typed-held': 'No-op: typing into a session already held keeps the same hold.',
  'release-unheld': 'No-op: releasing a session that is not held changes nothing the model tracks.',
  'cap-positive': 'callboard cap refuses a cap below 1.',
} as const;

export type SkipRule = keyof typeof SKIP_RULES;

function hasRole(w: World, role: RoleName): boolean {
  return role === 'author' ? w.config.author : w.config.reviewer;
}

/** Null when the event can follow the world as it stands; otherwise the rule that skips it. */
export function allowed(w: World, e: Ev): SkipRule | null {
  if (e.kind === 'start') return w.started ? 'start-once' : null;
  if (e.kind === 'cap') return (w.cap ?? DEFAULT_MAX_ROUNDS) + e.delta < 1 ? 'cap-positive' : null;
  if (!w.started) return 'not-started';
  switch (e.kind) {
    case 'commit':
    case 'submit':
    case 'rebase':
    case 'author-round':
      return hasRole(w, 'author') ? null : 'no-session';
    case 'review':
      return hasRole(w, 'reviewer') ? null : 'no-session';
    case 'typed':
      if (!hasRole(w, e.role)) return 'no-session';
      return w.typed[e.role] ? 'typed-held' : null;
    case 'release':
      if (!hasRole(w, e.role)) return 'no-session';
      return w.typed[e.role] ? null : 'release-unheld';
    case 'ask':
      return hasRole(w, 'author') || hasRole(w, 'reviewer') ? null : 'no-session';
    case 'answer':
      return w.questions.some((q) => q.open) ? null : 'no-question';
    case 'verdict': {
      const last = w.rounds.at(-1);
      if (!last || last.role !== 'reviewer' || last.verdict !== null) return 'verdict-target';
      return w.overrides[last.n] === e.verdict ? 'verdict-same' : null;
    }
  }
}

function round(w: World, role: RoleName, verdict: Verdict | null, named = false): Round {
  const n = w.rounds.length + 1;
  const prev = [...w.rounds].reverse().find((r) => r.role !== role);
  const tip = sha(w.head);
  return Object.freeze({
    n,
    agent: role === 'author' ? AUTHOR.agentName : REVIEWER.agentName,
    role,
    verdict,
    branch: 'feat/sim',
    base: 'main',
    commit: named ? (w.submissions.at(-1)?.commit ?? tip) : tip,
    ...(named ? { tip } : {}),
    mergeBase: sha(0),
    repliesTo: prev ? prev.n : null,
    written: `2026-11-29T00:00:${String(n).padStart(2, '0')}-0800`,
    body: `${role} round ${n}`,
    hash: '',
  });
}

function submit(w: World, inputs: boolean, rebaseOf: string | null, plan = false): World {
  const id = w.submissions.length + 1;
  const s: Submission = { id, revision: sha(w.head).slice(0, 12), commit: sha(w.head), roundsBefore: w.rounds.length, plan, inputs, rebaseOf };
  return { ...w, submissions: [...w.submissions, s] };
}

/** The world after one allowed event. Never mutates its argument. */
export function apply(w: World, e: Ev): World {
  switch (e.kind) {
    case 'start': return { ...w, started: true };
    case 'commit': return { ...w, head: w.head + 1 };
    case 'submit': return submit(w, e.inputs, null, !!e.plan);
    case 'rebase': return submit({ ...w, head: w.head + 1 }, true, sha(w.head));
    case 'author-round': return { ...w, rounds: [...w.rounds, round(w, 'author', null)] };
    case 'review': return { ...w, rounds: [...w.rounds, round(w, 'reviewer', e.verdict, !!e.named)] };
    case 'verdict': return { ...w, overrides: { ...w.overrides, [w.rounds.at(-1)!.n]: e.verdict } };
    case 'ask': {
      const id = w.questions.length + 1;
      return { ...w, questions: [...w.questions, { id, text: `question ${id}`, open: true }] };
    }
    case 'answer': {
      const first = w.questions.findIndex((q) => q.open);
      return { ...w, questions: w.questions.map((q, i) => (i === first ? { ...q, open: false } : q)) };
    }
    case 'typed': return { ...w, typed: { ...w.typed, [e.role]: true } };
    case 'release': return { ...w, typed: { ...w.typed, [e.role]: false } };
    case 'cap': return { ...w, cap: (w.cap ?? DEFAULT_MAX_ROUNDS) + e.delta };
  }
}

/**
 * What the watcher passes to predict for this world, built the way
 * taskSnapshot builds it: the developer's verdicts apply to reviewer rounds
 * that carry none, and the latest submission is the one with the highest id.
 * `rounds` defaults to the model's own; the replay check passes the thread
 * as parseFeedback read it.
 */
export function predictInput(w: World, rounds: readonly Round[] = w.rounds): PredictInput {
  const effective = rounds.map((r) => {
    const o = w.overrides[r.n];
    return o && r.verdict === null && r.role === 'reviewer' ? Object.freeze({ ...r, verdict: o }) : r;
  });
  const subs: SubmissionRef[] = w.submissions.map((s) => ({ id: s.id, revision: s.revision, commit: s.commit, roundsBefore: s.roundsBefore, plan: s.plan }));
  return {
    rounds: effective,
    author: w.config.author ? AUTHOR : null,
    reviewer: w.config.reviewer ? REVIEWER : null,
    submission: subs.at(-1) ?? null,
    submissions: subs,
    openQuestions: w.questions.filter((q) => q.open).map((q) => ({ id: q.id, text: q.text })),
    cap: w.cap,
    started: w.started,
  };
}

/**
 * The thread as `git review-feedback --all --peek` prints it: each round
 * file under its marker, then a blank line. Matches bridge/install.sh.
 */
export function feedbackText(rounds: readonly Round[]): string {
  const out: string[] = [];
  for (const r of rounds) {
    out.push(`--- ${String(r.n).padStart(3, '0')}-${r.agent}-${r.commit.slice(0, 7)} ---`);
    out.push('---');
    out.push(`round:       ${r.n}`);
    out.push(`agent:       ${r.agent}`);
    out.push(`role:        ${r.role}`);
    if (r.verdict) out.push(`verdict:     ${r.verdict}`);
    out.push(`branch:      ${r.branch}`);
    out.push(`base:        ${r.base}`);
    out.push(`commit:      ${r.commit}`);
    if (r.tip !== undefined) out.push(`tip:         ${r.tip}`);
    out.push(`merge_base:  ${r.mergeBase}`);
    if (r.repliesTo !== null) out.push(`replies_to:  ${r.repliesTo}`);
    out.push(`written:     ${r.written}`);
    out.push('---');
    out.push('');
    out.push(r.body);
    out.push('');
  }
  return out.join('\n');
}

/** One sequence and the world after it. seq is live: valid during the visit only; copy it to keep it. */
export interface Node {
  config: Config;
  seq: readonly Ev[];
  world: World;
}

export interface Enumeration {
  /** Sequences (nodes) visited, the empty one included. */
  sequences: number;
  /** Events refused, by rule. */
  skipped: Record<SkipRule, number>;
}

/**
 * Visits every sequence up to `bound` events, depth first, in ALPHABET
 * order. `visit` returns false to stop descending below a node.
 */
export function enumerate(config: Config, bound: number, visit: (n: Node) => boolean | void): Enumeration {
  const skipped = Object.fromEntries(Object.keys(SKIP_RULES).map((k) => [k, 0])) as Record<SkipRule, number>;
  let sequences = 0;
  const seq: Ev[] = [];
  const walk = (w: World): void => {
    sequences++;
    const go = visit({ config, seq, world: w });
    if (go !== false && seq.length < bound) {
      for (const e of ALPHABET) {
        const rule = allowed(w, e);
        if (rule) {
          skipped[rule]++;
          continue;
        }
        seq.push(e);
        walk(apply(w, e));
        seq.pop();
      }
    }
  };
  walk(initial(config));
  return { sequences, skipped };
}
