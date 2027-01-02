// Properties of predict, checked on every sequence the generator in
// events.ts enumerates. Each property has a name, a one-line rationale, and a
// check that returns null when it holds or a description of what broke.
import { isTurn, predict, predictionKey, type HoldWhy, type Prediction, type Turn, type PredictInput } from '../../src/core/predict.ts';
import { parseFeedback, type Round } from '../../src/core/thread.ts';
import { DEFAULT_MAX_ROUNDS } from '../../src/core/prefs.ts';
import { apply, AUTHOR, CONFIGS, enumerate, feedbackText, predictInput, REVIEWER, seqName, type Config, type Ev, type Node, type SkipRule, type World } from './events.ts';

/** Every value of next; the Record makes tsc fail when the union grows and this does not. */
const NEXTS: Record<Prediction['next'], true> = {
  author: true, reviewer: true, worker: true, converged: true, finished: true, 'waiting-on-yao': true, queued: true, planned: true,
};

/**
 * Every hold, and where Callboard shows it to the developer (src/view.ts,
 * attention). A why missing here fails tsc.
 */
export const HOLD_SHOWN: Record<HoldWhy, string> = {
  question: 'the [question] item for the open question',
  'docs-check': 'the [behavior-change] or [skills] item',
  'no-verdict': 'a [hold-no-verdict] item: callboard verdict',
  'signature-mismatch': 'a [hold-signature-mismatch] item: inspect the thread',
  'round-cap': 'a [hold-round-cap] item: callboard cap',
  'missing-role': 'a [hold-missing-role] item: callboard plan or assign',
  'after-convergence': 'a [hold-after-convergence] item: inspect the thread',
};

export interface Ctx {
  node: Node;
  input: PredictInput;
  p: Prediction;
  /** The prediction after each prefix of the sequence, this one last. */
  preds: readonly Prediction[];
  /** The prediction for the same sequence with every event in PAUSES taken out. */
  withoutPauses: () => Prediction;
}

export interface Property {
  name: string;
  why: string;
  check: (c: Ctx) => string | null;
}

const describe = (p: Prediction): string =>
  isTurn(p) ? `${p.next}'s turn (${p.trigger ?? 'working'})` : p.next === 'waiting-on-yao' ? `hold ${p.why}` : p.next;

/**
 * Freezes the input in place, so predict throws if it writes to it. The
 * world is never mutated (apply copies), so freezing what it shares is safe.
 * Rounds and participants are frozen already (see events.ts).
 */
function frozen(input: PredictInput): PredictInput {
  for (const s of input.submissions ?? []) Object.freeze(s);
  Object.freeze(input.rounds);
  Object.freeze(input.submissions);
  Object.freeze(input.openQuestions);
  return Object.freeze(input);
}

/**
 * parseFeedback of the thread as the bridge prints it, cached: many
 * sequences share one thread. The model derives every header field and the
 * body of a round from its role, verdict, commit, and the tip a named round
 * records, so those make the key.
 */
const parsed = new Map<string, Round[]>();
const parsedOf = new WeakMap<readonly Round[], Round[]>();
function readBack(rounds: readonly Round[]): Round[] {
  let r = parsedOf.get(rounds);
  if (r) return r;
  const key = rounds.map((x) => `${x.role}/${x.verdict}/${x.commit.slice(0, 2)}/${x.tip?.slice(0, 2) ?? ''}`).join(' ');
  r = parsed.get(key);
  if (!r) {
    r = parseFeedback(feedbackText(rounds));
    parsed.set(key, r);
  }
  parsedOf.set(rounds, r);
  return r;
}

/**
 * Whether two predictions from the same input are equal. predict returns the
 * input's own round, target, and submission objects, so those compare by
 * identity; anything else must be equal as JSON.
 */
function same(a: Prediction, b: Prediction): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const x = (a as unknown as Record<string, unknown>)[k];
    const y = (b as unknown as Record<string, unknown>)[k];
    if (x === y) continue;
    if (!x || !y || typeof x !== 'object' || JSON.stringify(x) !== JSON.stringify(y)) return false;
  }
  return true;
}

/** Events that only pause a task: questions and their answers, typed prompts and their releases. */
const PAUSES = new Set<Ev['kind']>(['ask', 'answer', 'typed', 'release']);

/**
 * Which reviewer rounds converged on every commit handed to the reviewer,
 * and the reviewer rounds since the last that did (what the cap counts).
 * A converged round is accepted when every commit recorded since the
 * reviewer's previous round is the round's own tip: each submission since
 * then, each author round since then (unless that previous round was
 * accepted: after an accepted convergence only a submission reopens review),
 * and the previous round's tip when it converged but was not accepted. With
 * nothing recorded since, the round before it stands for what was handed.
 * Commits only move forward in the model, so "every one equals the tip"
 * is "the earliest equals the tip".
 */
/** Where the branch was when a round was signed. */
const tipAt = (r: { commit: string; tip?: string }) => r.tip ?? r.commit;

function reviewState(input: PredictInput): { accepted: Set<number>; unconverged: number } {
  const rounds = input.rounds;
  const subs = input.submissions ?? [];
  const accepted = new Set<number>();
  let prev = -1;
  let unconverged = 0;
  rounds.forEach((r, i) => {
    if (r.role !== 'reviewer') return;
    const prevAccepted = prev >= 0 && accepted.has(rounds[prev]!.n);
    const handed: string[] = subs.filter((s) => s.roundsBefore > prev && s.roundsBefore <= i).map((s) => s.commit);
    // A catch-up hands the tip its round was signed at.
    if (prev >= 0 && !prevAccepted) {
      if (rounds[prev]!.verdict === 'converged') handed.push(tipAt(rounds[prev]!));
      for (const a of rounds.slice(prev + 1, i)) if (a.role === 'author') handed.push(a.commit);
    }
    if (!handed.length && i > 0) handed.push(tipAt(rounds[i - 1]!));
    // A round that names the commit it reviewed is taken at its word: it covers the branch if the tip had not moved past it.
    const ok = r.verdict === 'converged' && (r.tip !== undefined ? r.commit === r.tip : handed.every((c) => c === r.commit));
    if (ok) accepted.add(r.n);
    unconverged = ok ? 0 : unconverged + 1;
    prev = i;
  });
  return { accepted, unconverged };
}

/** Whether the round at index i reviewed a plan: the submission it followed most closely was made with --plan. */
const reviewedPlan = (input: PredictInput, i: number): boolean => !!(input.submissions ?? []).filter((s) => s.roundsBefore <= i).at(-1)?.plan;

/**
 * The events after which a superseded trigger may come back: the
 * developer's own decisions. "start review:findings cap-1 cap+1" and
 * "start review:none verdict:findings verdict:converged verdict:findings"
 * bring round:1 back. The engine then puts the cancelled, never-sent
 * handoff back to pending (ensureHandoff; test/handoff-revive.test.ts).
 * Before that fix, nobody was prompted.
 */
const DEVELOPER_RETURNS = new Set<Ev['kind']>(['cap', 'verdict']);

/**
 * A submission the reviewer was never told of that the request leaves out,
 * or one it lists although an accepted convergence covers it. Never told of:
 * made after the reviewer's last round, or during it and of a later commit
 * than the round's own.
 */
function missedSubmission(input: PredictInput, p: Turn): string | null {
  const { accepted } = reviewState(input);
  const li = input.rounds.findLastIndex((r) => r.role === 'reviewer');
  const last = input.rounds[li];
  const settled = input.rounds.findLastIndex((r) => accepted.has(r.n));
  const subs = input.submissions ?? [];
  const own = last?.tip === undefined ? -1 : subs.findIndex((s) => s.commit === last.commit);
  for (const [n, s] of subs.entries()) {
    const listed = !!p.covers?.includes(s);
    if (s.roundsBefore <= settled) {
      if (listed) return `S${s.id} is listed again after a convergence covered it`;
    } else if (!listed && (s.roundsBefore > li || (own >= 0 && n > own && s.commit !== last!.commit && s.roundsBefore === li))) {
      return `S${s.id} is not listed, and no review has covered it`;
    }
  }
  if (p.submission && !p.covers?.includes(p.submission)) return `the submission under review, S${p.submission.id}, is not listed`;
  return null;
}

const isQuestionHold = (p: Prediction) => p.next === 'waiting-on-yao' && p.why === 'question';
const trigger = (p: Prediction) => (isTurn(p) ? p.trigger : null);

export const PROPERTIES: readonly Property[] = [
  {
    name: 'total',
    why: 'The watcher predicts every task on every pass; a throw or an unknown next stops that task.',
    check: ({ p }) => (p && Object.hasOwn(NEXTS, p.next) && !(p.next === 'worker') ? null : `next is ${String(p?.next)}`),
  },
  {
    name: 'deterministic',
    why: 'The same thread and records must give the same turn on every pass, and predict must not change what it reads.',
    check: ({ input, p }) => {
      let again: Prediction;
      try {
        again = predict(frozen(input));
      } catch (e) {
        return `predict wrote to its input: ${(e as Error).message}`;
      }
      return same(again, p) ? null : `a second call gave ${describe(again)}, the first ${describe(p)}`;
    },
  },
  {
    name: 'replay',
    why: 'Invariant 6: the turn after the events one at a time equals the turn read from the full history, the thread as the bridge prints it and parseFeedback reads it.',
    check: ({ node, p }) => {
      const full = predict(predictInput(node.world, readBack(node.world.rounds)));
      if (predictionKey(full) !== predictionKey(p) || full.reason !== p.reason) {
        return `from the history: ${describe(full)} (${full.reason}); one at a time: ${describe(p)} (${p.reason})`;
      }
      return null;
    },
  },
  {
    name: 'turn-has-role',
    why: 'A turn is delivered to its target; a target that is not the task\'s participant in that role would send a prompt to the wrong session.',
    check: ({ input, p }) => {
      if (!isTurn(p)) return null;
      const want = p.next === 'author' ? input.author : p.next === 'reviewer' ? input.reviewer : null;
      if (!want) return `${p.next}'s turn, but the task has no ${p.next}`;
      if (p.target !== want) return `${p.next}'s turn names ${p.target?.agentName ?? 'nobody'}, not ${want.agentName}`;
      return null;
    },
  },
  {
    name: 'hold-is-shown',
    why: 'A hold waits on the developer, so it must be one attention lists, with a reason, at the round it holds.',
    check: ({ input, p }) => {
      if (p.next !== 'waiting-on-yao') return null;
      if (!Object.hasOwn(HOLD_SHOWN, p.why)) return `hold ${p.why} is not one Callboard shows`;
      if (!p.reason.trim()) return `hold ${p.why} has no reason`;
      const last = input.rounds.at(-1) ?? null;
      if ((p.round?.n ?? null) !== (last?.n ?? null)) return `hold ${p.why} names round ${p.round?.n ?? 'none'}, the latest is ${last?.n ?? 'none'}`;
      if (p.why === 'question' && !p.reason.includes(`Q${input.openQuestions[0]?.id}`)) return `the question hold does not name Q${input.openQuestions[0]?.id}`;
      return null;
    },
  },
  {
    name: 'converged-stays',
    why: 'A converged review is done: Callboard reports it converged and prompts nobody, unless the developer must act, commits went unreviewed, or the review was of a plan, which the author then implements.',
    check: ({ input, p }) => {
      // As the task brief stated it: after a converged round with no later
      // submission, converged, unless a question is open or the cap is
      // reached. The enumeration broke it with "start submit commit
      // review:converged": the round was signed at commit 2, but the
      // reviewer was handed commit 1, so Callboard asks for a catch-up review
      // of commit 2 (by design; see handedCommit in src/core/predict.ts).
      // Stated here with that exception, checked against an oracle written
      // apart from predict's code.
      const last = input.rounds.at(-1);
      if (!last || last.role !== 'reviewer' || last.verdict !== 'converged') return null;
      if (input.submission && input.submission.roundsBefore >= last.n) return null;
      if (input.openQuestions.length) return null;
      const review = reviewState(input);
      if (review.accepted.has(last.n) && reviewedPlan(input, input.rounds.length - 1)) {
        return p.next === 'author' && p.kind === 'implement' && p.round === last ? null : `round ${last.n} converged on a plan, but the prediction is ${describe(p)}: ${p.reason}`;
      }
      if (review.accepted.has(last.n)) {
        return p.next === 'converged' && p.round === last ? null : `round ${last.n} covers every commit handed to the reviewer, but the prediction is ${describe(p)}: ${p.reason}`;
      }
      if (review.unconverged >= (input.cap ?? DEFAULT_MAX_ROUNDS)) {
        return p.next === 'waiting-on-yao' && p.why === 'round-cap' ? null : `a catch-up is due at the cap, but the prediction is ${describe(p)}`;
      }
      if (p.next === 'reviewer' && p.kind === 'catch-up' && p.round === last && p.reviewed && p.reviewed !== tipAt(last)) return null;
      return `round ${last.n} was signed at ${tipAt(last).slice(0, 4)} past a commit handed to the reviewer, but the prediction is ${describe(p)}: ${p.reason}`;
    },
  },
  {
    name: 'question-blocks',
    why: 'An open question pauses the task: no prompt may reach a session until the developer answers.',
    check: ({ input, p }) => (input.openQuestions.length && isTurn(p) ? `Q${input.openQuestions[0]!.id} is open, but it is ${describe(p)}` : null),
  },
  {
    name: 'pauses-transparent',
    why: 'Questions and typed prompts only pause: once answered or released, the turn is what it would be without them, so a paused handoff resumes instead of being replaced.',
    check: ({ node, p, withoutPauses }) => {
      if (node.world.questions.some((q) => q.open)) return null;
      const without = withoutPauses();
      return without === p || predictionKey(without) === predictionKey(p) ? null : `${describe(p)}, but without the pauses ${describe(without)}`;
    },
  },
  {
    name: 'trigger-single-use',
    why: 'A trigger names one event to answer: once the prediction moves away from it (except while a question pauses it), only a developer reversing a decision brings it back, and the engine then revives its unsent handoff.',
    check: ({ node, preds, p }) => {
      const k = trigger(p);
      if (!k) return null;
      const d = preds.length - 1;
      let left = -1;
      for (let j = d - 1; j >= 0; j--) {
        const pj = preds[j]!;
        if (trigger(pj) === k) {
          if (left <= j) continue;
          // The events between the one that superseded it and the one that
          // made it current again; a developer's decision among them may
          // bring it back (DEVELOPER_RETURNS).
          let back = left + 1;
          while (trigger(preds[back]!) !== k) back++;
          if (node.seq.slice(left, back).some((e) => DEVELOPER_RETURNS.has(e.kind))) return null;
          return `trigger ${k} was current after event ${j}, superseded after event ${left} (${describe(preds[left]!)}), and is current again`;
        } else if (!isQuestionHold(pj) && left < 0) {
          left = j;
        }
      }
      return null;
    },
  },
  {
    name: 'turn-carries-prompt',
    why: 'composePrompt reads the round or submission a turn names (p.round!, p.submission!); a turn without them crashes the pass that delivers it. A review request also lists the submissions no review has covered; one left out is lost to the reviewer.',
    check: ({ input, p }) => {
      if (!isTurn(p) || !p.trigger) return null;
      // The review of an implementation starts afresh after its plan converged.
      const { accepted } = reviewState(input);
      const plan = input.rounds.findLastIndex((r, i) => accepted.has(r.n) && reviewedPlan(input, i));
      const firstReview = !input.rounds.slice(plan + 1).some((r) => r.role === 'reviewer');
      switch (p.kind) {
        case 'findings':
          return p.round && p.round.verdict === 'findings' ? null : 'a findings turn without a findings round';
        case 'catch-up':
          if (!p.round || !p.reviewed) return 'a catch-up without its round and reviewed commit';
          return missedSubmission(input, p);
        case 'implement':
          return p.round && p.round.verdict === 'converged' ? null : 'an implement turn without the round that converged';
        case 'first-review':
        case 're-review':
          if (!p.round && !p.submission) return `a ${p.kind} with neither a round nor a submission`;
          if ((p.kind === 'first-review') !== firstReview) return `kind ${p.kind}, but ${firstReview ? 'no' : 'a'} reviewer round of this work exists`;
          return missedSubmission(input, p);
        default:
          return `a turn with trigger ${p.trigger} and kind ${String(p.kind)}`;
      }
    },
  },
];

export interface Violation {
  config: string;
  seq: string;
  length: number;
  detail: string;
}

export interface Report {
  bound: number;
  sequences: number;
  byConfig: Record<string, number>;
  skipped: Record<SkipRule, number>;
  /** The shortest sequence breaking each property, or none. */
  shortest: Record<string, Violation | null>;
  /** How many sequences broke each property. */
  count: Record<string, number>;
  ms: number;
}

/** Checks every property on every sequence up to `bound`, on every config. */
export function checkAll(bound: number, props: readonly Property[] = PROPERTIES, configs: readonly Config[] = CONFIGS): Report {
  const started = Date.now();
  const shortest: Record<string, Violation | null> = Object.fromEntries(props.map((x) => [x.name, null]));
  const count: Record<string, number> = Object.fromEntries(props.map((x) => [x.name, 0]));
  const byConfig: Record<string, number> = {};
  let skipped: Record<string, number> = {};
  let sequences = 0;
  for (const config of configs) {
    const preds: Prediction[] = [];
    // The world without pauses after each prefix. Before the first pause it is
    // the sequence's own, so what is kept under it here goes once the walk has
    // left it. A pause keeps its parent's, and the same event after the same
    // world gives the same object, which sequences that pause there share.
    const bare: World[] = [];
    const barePred = new WeakMap<World, Prediction>();
    const bareNext = new WeakMap<World, Map<Ev, World>>();
    const step = (w: World, e: Ev): World => {
      let m = bareNext.get(w);
      if (!m) bareNext.set(w, (m = new Map()));
      let n = m.get(e);
      if (!n) m.set(e, (n = apply(w, e)));
      return n;
    };
    const res = enumerate(config, bound, (node) => {
      const input = predictInput(node.world);
      const d = node.seq.length;
      const e = node.seq[d - 1];
      bare.length = d;
      const own: boolean = !node.seq.some((x) => PAUSES.has(x.kind));
      bare.push(own ? node.world : PAUSES.has(e!.kind) ? bare[d - 1]! : step(bare[d - 1]!, e!));
      const withoutPauses = (): Prediction => {
        const w = bare[d]!;
        if (w === node.world) return p;
        let q = barePred.get(w);
        if (!q) {
          q = predict(predictInput(w));
          barePred.set(w, q);
        }
        return q;
      };
      let p: Prediction;
      try {
        p = predict(input);
      } catch (e) {
        p = { next: 'thrown' as never, reason: (e as Error).message } as unknown as Prediction;
      }
      preds.length = d;
      preds.push(p);
      const ctx: Ctx = { node, input, p, preds, withoutPauses };
      for (const prop of props) {
        let bad: string | null;
        try {
          bad = prop.check(ctx);
        } catch (e) {
          bad = `the check threw: ${(e as Error).message}`;
        }
        if (!bad) continue;
        count[prop.name]!++;
        const s = shortest[prop.name];
        if (!s || d < s.length) shortest[prop.name] = { config: config.name, seq: seqName(node.seq), length: d, detail: bad };
      }
    });
    byConfig[config.name] = res.sequences;
    sequences += res.sequences;
    for (const [k, v] of Object.entries(res.skipped)) skipped[k] = (skipped[k] ?? 0) + v;
  }
  return { bound, sequences, byConfig, skipped: skipped as Record<SkipRule, number>, shortest, count, ms: Date.now() - started };
}

export { AUTHOR, REVIEWER };
