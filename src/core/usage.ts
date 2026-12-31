// What sessions use and roughly cost: the pure rules behind `callboard usage`
// and the agents view's usage pane. Token classes, the price table, the
// phases of a task, turns, and the pivot (grouping, filters, measures). No
// I/O: src/usage.ts reads the calls, turns, and rounds from the database and
// hands them here.

/** The token classes a response's usage is split into. Disjoint: their sum is every token the response used. */
export const CLASSES = ['input', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'output', 'reasoning'] as const;
export type TokenClass = (typeof CLASSES)[number];
export type Tokens = Record<TokenClass, number>;

/** How each class reads to the developer. */
export const CLASS_LABEL: Record<TokenClass, string> = {
  input: 'input', cacheRead: 'cache read', cacheWrite: 'cache write 5m', cacheWrite1h: 'cache write 1h', output: 'output', reasoning: 'reasoning',
};

export function noTokens(): Tokens {
  return { input: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, reasoning: 0 };
}

export function sumTokens(t: Tokens): number {
  return CLASSES.reduce((n, k) => n + t[k], 0);
}

export function addTokens(into: Tokens, t: Tokens): void {
  for (const k of CLASSES) into[k] += t[k];
}

const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);

/**
 * A Claude Code response's usage, by class. Cache writes split into 5-minute
 * and 1-hour when the transcript says (usage.cache_creation); when it does
 * not, a main session's are taken as 1-hour and a subagent's as 5-minute, as
 * Claude Code sets them (ccost reads them the same way).
 */
export function claudeTokens(usage: Record<string, unknown>, main: boolean): Tokens {
  const t = noTokens();
  t.input = n(usage['input_tokens']);
  t.cacheRead = n(usage['cache_read_input_tokens']);
  t.output = n(usage['output_tokens']);
  const written = n(usage['cache_creation_input_tokens']);
  const split = usage['cache_creation'] as Record<string, unknown> | undefined;
  if (split && typeof split === 'object' && ('ephemeral_5m_input_tokens' in split || 'ephemeral_1h_input_tokens' in split)) {
    t.cacheWrite = n(split['ephemeral_5m_input_tokens']);
    t.cacheWrite1h = n(split['ephemeral_1h_input_tokens']);
    // Anything the split leaves out is written at the session's usual duration.
    const rest = written - t.cacheWrite - t.cacheWrite1h;
    if (rest > 0) t[main ? 'cacheWrite1h' : 'cacheWrite'] += rest;
  } else if (main) t.cacheWrite1h = written;
  else t.cacheWrite = written;
  return t;
}

/**
 * Codex's cumulative usage (total_token_usage), by class. Cached input and
 * cache writes are part of input_tokens, and reasoning is part of
 * output_tokens (total_tokens = input_tokens + output_tokens), so each is
 * taken out of the class that holds it. A count of total_tokens alone, with
 * no classes, is input.
 */
export function codexTokens(total: Record<string, unknown>): Tokens {
  const t = noTokens();
  const input = n(total['input_tokens']);
  const output = n(total['output_tokens']);
  t.cacheRead = Math.min(n(total['cached_input_tokens']), input);
  t.cacheWrite = Math.min(n(total['cache_write_input_tokens']), input - t.cacheRead);
  t.input = input - t.cacheRead - t.cacheWrite;
  t.reasoning = Math.min(n(total['reasoning_output_tokens']), output);
  t.output = output - t.reasoning;
  const rest = n(total['total_tokens']) - sumTokens(t);
  if (rest > 0) t.input += rest;
  return t;
}

/** What one class costs, in US dollars per million tokens. */
export type Price = Partial<Record<TokenClass, number>>;

export interface PriceEntry {
  /** A model ID; it also matches the ID with a date or version after it (see priceFor). */
  model: string;
  price: Price;
  /** Where the figures come from: the published list price and its date, or the developer's setting. */
  source: string;
}

/** When the built-in prices were read from the providers' published list prices. */
export const PRICES_AS_OF = '2026-12-23';

/**
 * Published list prices, per million tokens, for the models Callboard's
 * sessions use, as of PRICES_AS_OF. Standard tier and the shortest context
 * tier: Claude Haiku 5.5 bills prompts over 100k tokens at $0.50 / $2.50,
 * and OpenAI bills a request over 272K input tokens at higher rates, which
 * this does not model. OpenAI's cache write is its 30-minute one; it also
 * lists a 12-hour write at twice that, which this does not model either.
 * Its page does not say how reasoning tokens are billed: they are assumed
 * to bill as output. `callboard config set price` overrides any of them. A
 * model with no entry never takes a related model's price: the developer is
 * told it has none (priceItems in src/usage.ts).
 */
export const DEFAULT_PRICES: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16, output: 40 },
  'claude-fable-5-1': { input: 10, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20, output: 50 },
  'claude-opus-5-6': { input: 4, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8, output: 20 },
  'claude-opus-5-5': { input: 4, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8, output: 20 },
  'claude-sonnet-5-6': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4, output: 10 },
  'claude-sonnet-5-5': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4, output: 10 },
  'claude-haiku-5-5': { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2, output: 0.5 },
  'gpt-6.3-astra': { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40, reasoning: 40 },
  'gpt-6.2-astra': { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40, reasoning: 40 },
  'gpt-6.2-sol': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10, reasoning: 10 },
  'gpt-6-astra': { input: 10, cacheRead: 1, cacheWrite: 12.5, output: 50, reasoning: 50 },
};

/** Where each harness's provider publishes its prices. A harness not here has no published prices, and its models are never flagged. */
export const PRICE_PAGES: Record<string, { provider: string; url: string }> = {
  claude: { provider: 'Anthropic', url: 'https://platform.claude.com/docs/en/about-claude/pricing' },
  codex: { provider: 'OpenAI', url: 'https://developers.openai.com/api/docs/pricing' },
};

/** The model of a call whose line names none. */
export const UNKNOWN_MODEL = 'unknown';

/** The flag names `config set price` takes, by class. */
export const PRICE_FLAGS: Record<string, TokenClass> = {
  input: 'input', 'cache-read': 'cacheRead', 'cache-write': 'cacheWrite', 'cache-write-1h': 'cacheWrite1h', output: 'output', reasoning: 'reasoning',
};

/**
 * Parses `input=4 output=20 cache-read=0.2 ...` into a price. Every class
 * not named is left out, and a call that uses it has no price for it.
 */
export function parsePrice(args: string[]): Price {
  if (!args.length) throw new Error(`name at least one price: ${Object.keys(PRICE_FLAGS).map((k) => `${k}=<dollars per million tokens>`).join(' ')}`);
  const out: Price = {};
  for (const a of args) {
    const m = /^([a-z0-9-]+)=(.*)$/.exec(a);
    const cls = m ? PRICE_FLAGS[m[1]!] : undefined;
    if (!m || !cls) throw new Error(`"${a}": a price is one of ${Object.keys(PRICE_FLAGS).join(', ')}, as name=<dollars per million tokens>`);
    const v = Number(m[2]);
    if (m[2] === '' || !Number.isFinite(v) || v < 0) throw new Error(`"${a}": the price must be a number of dollars per million tokens, 0 or more`);
    out[cls] = v;
  }
  return out;
}

/** The built-in prices with the developer's on top: a model the developer set replaces the built-in entry whole. */
export function priceTable(custom: Record<string, { price: Price; at: string }>): PriceEntry[] {
  const out = new Map<string, PriceEntry>();
  for (const [model, price] of Object.entries(DEFAULT_PRICES)) out.set(model, { model, price, source: `published list price as of ${PRICES_AS_OF}` });
  for (const [model, x] of Object.entries(custom)) out.set(model, { model, price: x.price, source: `set by you on ${x.at.slice(0, 10)}` });
  return [...out.values()].sort((a, b) => a.model.localeCompare(b.model));
}

/**
 * The entry for a model: its own, or the longest entry it starts with,
 * followed by a date or version ('-' and a digit), a context size ('['), or
 * a provider version ('@'). claude-haiku-4-5-20251001 is claude-haiku-4-5;
 * gpt-6-astra-mini is not gpt-6-astra.
 */
export function priceFor(table: PriceEntry[], model: string): PriceEntry | null {
  let best: PriceEntry | null = null;
  for (const e of table) {
    const hit = model === e.model || (model.startsWith(e.model) && /^(-\d|\[|@)/.test(model.slice(e.model.length)));
    if (hit && (!best || e.model.length > best.model.length)) best = e;
  }
  return best;
}

/** A group's estimated cost: dollars by class, and the tokens of classes that have no price. */
export interface Cost {
  usd: number;
  byClass: Record<TokenClass, number>;
  /** Tokens counted at no price: the model has no entry, or its entry leaves the class out. */
  unpriced: number;
}

export function noCost(): Cost {
  return { usd: 0, byClass: noTokens(), unpriced: 0 };
}

export function addCost(into: Cost, c: Cost): void {
  into.usd += c.usd;
  into.unpriced += c.unpriced;
  for (const k of CLASSES) into.byClass[k] += c.byClass[k];
}

export function costOf(t: Tokens, entry: PriceEntry | null): Cost {
  const c = noCost();
  for (const k of CLASSES) {
    if (!t[k]) continue;
    const p = entry?.price[k];
    if (p === undefined) c.unpriced += t[k];
    else {
      c.byClass[k] = (t[k] * p) / 1e6;
      c.usd += c.byClass[k];
    }
  }
  return c;
}

// ---------------------------------------------------------------- phases

/** The phases a task's work goes through, in order. */
export const IMPLEMENTATION = 'implementation';
export const FOLLOW_UP = 'follow-up';
export const reviewPhase = (k: number): string => `review ${k}`;

export interface PhaseInputs {
  /** Each revision submitted: when (ms), its commit, and whether it was a plan (submit --plan). */
  submissions: { at: number; commit: string; plan: boolean }[];
  /** Each reviewer round: when (ms), its verdict, its commit, and whether it is known to be on a plan (planVerdicts). */
  reviews: { at: number; verdict: string | null; commit: string; plan?: boolean }[];
  /** Each author round: when (ms), and its commit. */
  replies?: { at: number; commit: string }[];
}

/** One phase, from a time on (ms; -Infinity for the first). */
export interface PhaseMark {
  from: number;
  phase: string;
}

/**
 * A task's phases over time. Implementation lasts until the first
 * submission. Each submission starts the next review round, in which the
 * reviewer reviews and the author answers its findings, until the review
 * converges: the first reviewer round with verdict converged after the last
 * that left work to review, by its findings or by converging on a plan. From
 * then on is the follow-up (journal, PR body, PR), and a later submission (a
 * catch-up, or a journal close with no review) is part of it. Once the review of a plan has converged, the
 * author implements it: that is implementation again, until the next
 * submission.
 */
export function phaseTimeline(i: PhaseInputs): PhaseMark[] {
  const reviews = [...i.reviews].sort((a, b) => a.at - b.at);
  const submissions = [...i.submissions].sort((a, b) => a.at - b.at);
  /**
   * What the author put up for review, in order, and whether it was a plan:
   * each submission, and each round, whose commit is what the submission
   * before it was (an answer to findings on a plan is still the plan).
   */
  const put = [...submissions, ...(i.replies ?? []).map((r) => ({ ...r, plan: submissions.findLast((s) => s.at <= r.at)?.plan ?? false }))].sort((a, b) => a.at - b.at);
  /** Whether a round reviewed a plan: by the commit it is on, since an implementation may be waiting for review already; else by the latest put up before it. */
  const onPlan = (r: PhaseInputs['reviews'][number]): boolean => {
    if (r.plan) return true;
    const before = put.filter((x) => x.at <= r.at);
    return (before.findLast((x) => x.commit === r.commit) ?? before.at(-1))?.plan ?? false;
  };
  const lastOpen = reviews.findLastIndex((r) => r.verdict === 'findings' || (r.verdict === 'converged' && onPlan(r)));
  const converged = reviews.slice(lastOpen + 1).find((r) => r.verdict === 'converged')?.at ?? Infinity;
  const out: PhaseMark[] = [{ from: -Infinity, phase: IMPLEMENTATION }];
  let k = 0;
  submissions.forEach((s, n) => {
    if (s.at >= converged) return;
    out.push({ from: s.at, phase: reviewPhase(++k) });
    if (!s.plan) return;
    const last = reviews.filter((r) => r.at >= s.at && r.at < (submissions[n + 1]?.at ?? Infinity)).at(-1);
    if (last?.verdict === 'converged') out.push({ from: last.at, phase: IMPLEMENTATION });
  });
  if (converged < Infinity) out.push({ from: converged, phase: FOLLOW_UP });
  return out;
}

export function phaseAt(marks: PhaseMark[], at: number): string {
  let phase = marks[0]?.phase ?? IMPLEMENTATION;
  for (const m of marks) if (m.from <= at) phase = m.phase;
  return phase;
}

/** Phases in the order they happen: implementation, each review round, follow-up. */
export function phaseRank(p: string): number {
  if (p === IMPLEMENTATION) return 0;
  const m = /^review (\d+)$/.exec(p);
  if (m) return Number(m[1]);
  return p === FOLLOW_UP ? 1e6 : 1e6 + 1;
}

// ---------------------------------------------------------------- turns

/** What starts a participant's turn: its launch, or a prompt Callboard sent it (a handoff's kind: first-review, findings, journal, …). */
export interface TurnStart {
  at: number;
  prompt: string;
  /** The round the prompt concerns, when it names one. */
  round: number | null;
}

/** What a participant did that ends its turn: a round it wrote, a submission, a report. */
export interface TurnEnd {
  at: number;
  /** In words: "round 4", "submitted 1a2b3c4d5e", "reported". */
  what: string;
  /** The round it wrote, for a round. */
  round: number | null;
}

/** One turn of a participant: from the prompt that started it until the next one. */
export interface TurnSpan {
  /** 1 for the participant's first turn. */
  n: number;
  from: number;
  /** When the next turn starts; Infinity for the last. */
  to: number;
  prompt: string;
  /** The round the turn wrote; else the round its prompt concerns; else null. */
  round: number | null;
  /** The first signal or round in the turn, in words; null when it has none yet. */
  ended: string | null;
}

/**
 * A participant's turns, in order. A turn runs from its start until the
 * next one starts, so every call and skill use after the first start falls
 * in exactly one turn; the signal or round that ended it labels it.
 */
export function turnSpans(starts: TurnStart[], ends: TurnEnd[]): TurnSpan[] {
  const ss = [...starts].sort((a, b) => a.at - b.at);
  const es = [...ends].sort((a, b) => a.at - b.at);
  return ss.map((s, i) => {
    const to = ss[i + 1]?.at ?? Infinity;
    const inside = es.filter((e) => e.at >= s.at && e.at < to);
    return { n: i + 1, from: s.at, to, prompt: s.prompt, round: inside.find((e) => e.round !== null)?.round ?? s.round, ended: inside[0]?.what ?? null };
  });
}

/** The index of the turn holding a time: the last to start at or before it, or the first for a time before them all; -1 with no turns. */
export function spanAt(spans: TurnSpan[], at: number): number {
  let lo = 0;
  let hi = spans.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (spans[mid]!.from <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// ---------------------------------------------------------------- the pivot

/**
 * What use can be grouped, pivoted, and filtered by. turn, prompt, and
 * round are those of the turn a call fell in; skill is each skill invoked in
 * it; day and week are local; class is the token class.
 */
export const DIMENSIONS = [
  'task', 'initiative', 'workspace', 'role', 'agent', 'profile', 'harness', 'model', 'template', 'phase', 'subagent',
  'turn', 'prompt', 'round', 'skill', 'day', 'week', 'class',
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** A dimension as named: client, its name before workspaces were called that, is workspace. */
export function dimensionName(d: string): string {
  return d === 'client' ? 'workspace' : d;
}
/** The dimensions a call carries as attributes; day, week, class, and skill are derived. */
export type AttrDim = Exclude<Dimension, 'day' | 'week' | 'class' | 'skill'>;
export const PERIODS = ['day', 'week'] as const;
export type Period = (typeof PERIODS)[number];
/** Dimensions of a call and not of a turn: coverage, which counts turns, cannot use them. */
export const CALL_ONLY: readonly Dimension[] = ['model', 'subagent', 'class'];

export const MEASURES = ['cost', 'tokens', 'calls', 'coverage'] as const;
export type Measure = (typeof MEASURES)[number];

/** How a token class is named as a value of the class dimension. */
export const CLASS_KEY: Record<TokenClass, string> = {
  input: 'input', cacheRead: 'cache-read', cacheWrite: 'cache-write-5m', cacheWrite1h: 'cache-write-1h', output: 'output', reasoning: 'reasoning',
};

/** The value of a dimension a call or turn does not have, and of the skill dimension in a turn that invoked none. */
export const NONE = 'none';
/** The row or column the values past --top fold into. */
export const OTHER = 'other';

/** One response's use, with what it is attributed to. */
export interface Call {
  /** The response's key in usage_calls. */
  key: string;
  at: number;
  tokens: Tokens;
  attrs: Record<AttrDim, string>;
  /** The skills invoked in the turn the call fell in. */
  skills: string[];
}

/** One participant's turn, for coverage: what it is attributed to, and the skills it invoked. */
export interface Turn {
  /** The turn's ID, as the turn dimension names it. */
  id: string;
  /** When it started. */
  at: number;
  /** Every attribute but model and subagent. */
  attrs: Record<Exclude<AttrDim, 'model' | 'subagent'>, string>;
  skills: string[];
  /** Those of the skills whose SKILL.md it read with a shell command, and did not call as a tool. */
  read: string[];
  /** The calls made in it; a turn with none and no skill did no work and is left out. */
  calls: number;
  ended: string | null;
}

/** Each dimension's values to keep: a fact is in the slice when, for each one named, it has one of them. */
export type Where = Partial<Record<Dimension, string[]>>;

export interface PivotSpec {
  /** Nested, outermost first; none for the total alone. */
  rows: Dimension[];
  cols: Dimension | null;
  measure: Measure;
  /** Per level (and across): the largest N values, the rest folded into "other". */
  top: number | null;
  where: Where;
  /** Coverage: the skill whose coverage is shown when no row or column is the skill dimension. */
  skill?: string | null;
}

/** What a group of calls or turns adds up to. */
export interface Cell {
  /** Distinct calls. */
  calls: number;
  tokens: Tokens;
  cost: Cost;
  /** Coverage: the turns in the group, and those that invoked the skill. */
  turns: number;
  hits: number;
  /** Of the hits, those that only read the skill's SKILL.md. */
  read: number;
}

export interface PivotRow {
  /** The value of each row dimension, outermost first; a subtotal has fewer keys than the row dimensions, the total none. */
  keys: string[];
  /** The whole row, across every column. */
  total: Cell;
  /** One per column, in the pivot's column order; none without a column dimension. */
  cells: Cell[];
}

export interface Pivot {
  cols: string[];
  /** Every group, each subtotal before its subgroups. */
  rows: PivotRow[];
  total: PivotRow;
  /** The values each dimension has in the slice, at most VALUES_MAX each, for completing a filter. */
  values: Partial<Record<Dimension, string[]>>;
}

export const VALUES_MAX = 200;

/** Why a pivot cannot be made, in words; null when it can. */
export function specError(s: PivotSpec): string | null {
  const dims = [...s.rows, ...(s.cols ? [s.cols] : [])];
  for (const d of [...dims, ...Object.keys(s.where)]) if (!(DIMENSIONS as readonly string[]).includes(d)) return `"${d}" is not a dimension: ${DIMENSIONS.join(', ')}`;
  const twice = dims.find((d, i) => dims.indexOf(d) !== i);
  if (twice) return `${twice} is named twice in the rows and columns`;
  if (s.top !== null && !(Number.isInteger(s.top) && s.top > 0)) return 'top is a whole number of values, 1 or more';
  if (s.measure !== 'coverage') return null;
  const callOnly = [...dims, ...Object.keys(s.where)].find((d) => CALL_ONLY.includes(d as Dimension));
  if (callOnly) return `coverage counts turns, which have no ${callOnly}: leave ${CALL_ONLY.join(', ')} out of the rows, columns, and filters`;
  if (!dims.includes('skill') && !s.skill && (s.where.skill?.length ?? 0) !== 1) return 'coverage needs a skill: put skill in the rows or columns, or name one skill to filter on (skill=<name>)';
  return null;
}

interface Fact {
  id: string;
  at: number;
  attrs: Record<string, string>;
  skills: string[];
  /** A turn's skills it only read. */
  read?: string[];
  /** A turn, for coverage; else one token class of a call. */
  turn: boolean;
  cls: TokenClass | null;
  n: number;
  usd: number;
  priced: boolean;
}

const NATURAL: Partial<Record<Dimension, (a: string, b: string) => number>> = {
  day: (a, b) => a.localeCompare(b),
  week: (a, b) => a.localeCompare(b),
  phase: (a, b) => phaseRank(a) - phaseRank(b) || a.localeCompare(b),
  class: (a, b) => classRank(a) - classRank(b),
  round: (a, b) => (a === NONE ? 1 : 0) - (b === NONE ? 1 : 0) || Number(a) - Number(b),
};

function classRank(k: string): number {
  const i = CLASSES.findIndex((c) => CLASS_KEY[c] === k);
  return i < 0 ? CLASSES.length : i;
}

function emptyCell(): Cell {
  return { calls: 0, tokens: noTokens(), cost: noCost(), turns: 0, hits: 0, read: 0 };
}

function aggregate(facts: Iterable<Fact>, sel: Set<string> | null): Cell {
  const c = emptyCell();
  const calls = new Set<string>();
  for (const f of facts) {
    if (f.turn) {
      c.turns++;
      const used = sel ? f.skills.filter((s) => sel.has(s)) : [];
      if (used.length) c.hits++;
      if (used.length && used.every((s) => f.read?.includes(s))) c.read++;
      continue;
    }
    calls.add(f.id);
    if (!f.cls) continue;
    c.tokens[f.cls] += f.n;
    if (f.priced) {
      c.cost.byClass[f.cls] += f.usd;
      c.cost.usd += f.usd;
    } else c.cost.unpriced += f.n;
  }
  c.calls = calls.size;
  return c;
}

/** A cell's measure: dollars, tokens, calls, or coverage (0 to 1); null for coverage of no turns. */
export function measureOf(c: Cell, m: Measure): number | null {
  if (m === 'cost') return c.cost.usd;
  if (m === 'tokens') return sumTokens(c.tokens);
  if (m === 'calls') return c.calls;
  return c.turns ? c.hits / c.turns : null;
}

/** How groups rank by a measure: the measure, then tokens (or turns, for coverage). */
function weight(c: Cell, m: Measure): number[] {
  return [measureOf(c, m) ?? -1, m === 'coverage' ? c.turns : sumTokens(c.tokens)];
}

function byWeight(m: Measure) {
  return (a: [string, Cell], b: [string, Cell]): number => {
    const x = weight(a[1], m);
    const y = weight(b[1], m);
    return y[0]! - x[0]! || y[1]! - x[1]! || a[0].localeCompare(b[0], undefined, { numeric: true });
  };
}

/**
 * The values to show at one level, in order, given each value's cell: with
 * top, the largest N (by the measure), the rest folded. Days, weeks,
 * phases, token classes, and rounds are in their own order; the rest by the
 * measure, largest first; "other" last.
 */
function chooseValues(d: Dimension, cells: Map<string, Cell>, m: Measure, top: number | null): { kept: string[]; folded: string[] } {
  const ranked = [...cells.entries()].sort(byWeight(m)).map((e) => e[0]);
  const kept = top !== null && ranked.length > top ? ranked.slice(0, top) : ranked;
  const folded = ranked.slice(kept.length);
  const natural = NATURAL[d];
  if (natural) kept.sort(natural);
  return { kept, folded };
}

/** The use, grouped by the rows' dimensions (nested, with subtotals) and the column dimension, filtered, by the measure. */
export function pivot(calls: Call[], turns: Turn[], table: PriceEntry[], spec: PivotSpec): Pivot {
  const m = spec.measure;
  const where = spec.where;
  const facts: Fact[] = [];
  if (m === 'coverage') {
    for (const t of turns) {
      if (!t.calls && !t.skills.length) continue;
      facts.push({ id: t.id, at: t.at, attrs: t.attrs, skills: t.skills, read: t.read, turn: true, cls: null, n: 0, usd: 0, priced: false });
    }
  } else {
    const prices = new Map<string, PriceEntry | null>();
    for (const c of calls) {
      const model = c.attrs.model;
      if (!prices.has(model)) prices.set(model, priceFor(table, model));
      const cost = costOf(c.tokens, prices.get(model)!);
      const base = { id: c.key, at: c.at, attrs: c.attrs, skills: c.skills, turn: false };
      const used = CLASSES.filter((k) => c.tokens[k] > 0);
      if (!used.length) facts.push({ ...base, cls: null, n: 0, usd: 0, priced: true });
      for (const k of used) {
        const p = prices.get(model)?.price[k];
        facts.push({ ...base, cls: k, n: c.tokens[k], usd: p === undefined ? 0 : cost.byClass[k], priced: p !== undefined });
      }
    }
  }
  // Coverage: every turn is counted under each skill, and a group's hits are those that invoked its skill.
  const universe = where.skill ?? [...new Set([...facts.flatMap((f) => f.skills), ...(spec.skill ? [spec.skill] : [])])].sort();
  const raw = (f: Fact, d: Dimension): string[] => {
    switch (d) {
      case 'day': case 'week': return [periodOf(f.at, d)];
      case 'class': return [f.cls ? CLASS_KEY[f.cls] : NONE];
      case 'skill': return f.turn ? universe : f.skills.length ? [...new Set(f.skills)] : [NONE];
      default: return [f.attrs[d] || NONE];
    }
  };
  const valuesOf = (f: Fact, d: Dimension): string[] => {
    const v = raw(f, d);
    const keep = where[d];
    return keep ? v.filter((x) => keep.includes(x)) : v;
  };
  const slice = facts.filter((f) => (Object.keys(where) as Dimension[]).every((d) => valuesOf(f, d).length > 0));

  const values: Partial<Record<Dimension, string[]>> = {};
  for (const d of DIMENSIONS) {
    const seen = new Set<string>();
    for (const f of slice) {
      for (const v of valuesOf(f, d)) seen.add(v);
      if (seen.size >= VALUES_MAX) break;
    }
    values[d] = [...seen].sort(NATURAL[d] ?? ((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  }

  const partition = (fs: Fact[], d: Dimension): Map<string, Fact[]> => {
    const out = new Map<string, Fact[]>();
    for (const f of fs) for (const v of valuesOf(f, d)) {
      let l = out.get(v);
      if (!l) out.set(v, (l = []));
      l.push(f);
    }
    return out;
  };
  const selOf = (d: Dimension, v: string, folded: string[], sel: Set<string> | null): Set<string> | null =>
    d !== 'skill' ? sel : new Set(v === OTHER ? folded : [v]);
  // Above the skill dimension's level, or in the total column beside skill columns, a turn counts when it invoked any of the skills.
  const rootSel = spec.skill ? new Set([spec.skill]) : where.skill?.length === 1 ? new Set(where.skill)
    : [...spec.rows, spec.cols].includes('skill') ? new Set(universe) : null;

  // The columns, chosen over the whole slice.
  let cols: string[] = [];
  let colFolded: string[] = [];
  const colIndex = new Map<string, number>();
  if (spec.cols) {
    const parts = partition(slice, spec.cols);
    const cells = new Map([...parts].map(([v, fs]) => [v, aggregate(fs, selOf(spec.cols!, v, [], rootSel))]));
    const { kept, folded } = chooseValues(spec.cols, cells, m, spec.top);
    cols = folded.length ? [...kept, OTHER] : kept;
    colFolded = folded;
    kept.forEach((v, i) => colIndex.set(v, i));
    for (const v of folded) colIndex.set(v, kept.length);
  }
  const cellsOf = (fs: Fact[], sel: Set<string> | null): Cell[] => {
    if (!spec.cols) return [];
    const buckets: Set<Fact>[] = cols.map(() => new Set());
    for (const f of fs) for (const v of valuesOf(f, spec.cols)) {
      const i = colIndex.get(v);
      if (i !== undefined) buckets[i]!.add(f);
    }
    return buckets.map((b, i) => aggregate(b, selOf(spec.cols!, cols[i]!, colFolded, sel)));
  };

  const rows: PivotRow[] = [];
  const build = (fs: Fact[], level: number, keys: string[], sel: Set<string> | null): void => {
    if (level >= spec.rows.length) return;
    const d = spec.rows[level]!;
    const parts = partition(fs, d);
    const cells = new Map([...parts].map(([v, l]) => [v, aggregate(l, selOf(d, v, [], sel))]));
    const { kept, folded } = chooseValues(d, cells, m, spec.top);
    const groups: [string, Fact[]][] = kept.map((v) => [v, parts.get(v)!]);
    if (folded.length) groups.push([OTHER, [...new Set(folded.flatMap((v) => parts.get(v)!))]]);
    for (const [v, l] of groups) {
      const s = selOf(d, v, folded, sel);
      rows.push({ keys: [...keys, v], total: v === OTHER ? aggregate(l, s) : cells.get(v)!, cells: cellsOf(l, s) });
      build(l, level + 1, [...keys, v], s);
    }
  };
  build(slice, 0, [], rootSel);
  return { cols, rows, total: { keys: [], total: aggregate(slice, rootSel), cells: cellsOf(slice, rootSel) }, values };
}

/** The turns in a slice that did not invoke a skill, oldest first: where it was skipped. A filter on skill does not apply. */
export function missingTurns(turns: Turn[], where: Where, skill: string): Turn[] {
  const dims = (Object.keys(where) as Dimension[]).filter((d) => d !== 'skill');
  return turns
    .filter((t) => (t.calls > 0 || t.skills.length > 0) && !t.skills.includes(skill))
    .filter((t) => dims.every((d) => where[d]!.includes(d === 'day' || d === 'week' ? periodOf(t.at, d) : (t.attrs as Record<string, string>)[d] || NONE)))
    .sort((a, b) => a.at - b.at);
}

/** The local day (YYYY-MM-DD) of a time, or the Monday its week starts on. */
export function periodOf(at: number, per: Period): string {
  const d = new Date(at);
  if (per === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Parses filters as the developer writes them: dim=value, several values of
 * one dimension with commas, the same dimension again adding values.
 */
export function parseWhere(args: string[]): Where {
  const out: Where = {};
  for (const a of args) {
    const m = /^([a-z]+)=(.+)$/.exec(a);
    if (!m) throw new Error(`"${a}": a filter is <dimension>=<value>[,<value>…], as role=author or harness=claude,codex`);
    const d = dimensionName(m[1]!) as Dimension;
    if (!(DIMENSIONS as readonly string[]).includes(d)) throw new Error(`"${m[1]}" is not a dimension: ${DIMENSIONS.join(', ')}`);
    const vs = m[2]!.split(',').map((x) => x.trim()).filter(Boolean);
    out[d] = [...new Set([...(out[d] ?? []), ...vs])];
  }
  return out;
}

/** "$12.34", "$0.0042", "<$0.0001". */
export function usd(x: number): string {
  if (x === 0) return '$0';
  if (x < 0.0001) return '<$0.0001';
  if (x < 1) return `$${x.toPrecision(2).replace(/0+$/, '').replace(/\.$/, '')}`;
  return `$${x.toFixed(2)}`;
}

/** "42%", "<1%", "—". */
export function pct(share: number | null): string {
  if (share === null) return '—';
  if (share > 0 && share < 0.005) return '<1%';
  return `${Math.round(share * 100)}%`;
}

/** Each priced class's share of a row's cost, largest first: "cache read 61% · output 30% · …". */
export function classShares(c: Cost): string {
  if (c.usd <= 0) return '';
  return CLASSES.filter((k) => c.byClass[k] > 0)
    .sort((a, b) => c.byClass[b] - c.byClass[a])
    .map((k) => `${CLASS_LABEL[k]} ${pct(c.byClass[k] / c.usd)}`)
    .join(' · ');
}

/**
 * A time bound as the developer writes it: an ISO date or time, or how long
 * ago (30m, 12h, 7d, 2w). Returns epoch ms.
 */
export function parseWhen(s: string, now: number): number {
  const rel = /^(\d+(?:\.\d+)?)(m|h|d|w)$/.exec(s);
  if (rel) return now - Number(rel[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[rel[2] as 'm' | 'h' | 'd' | 'w'];
  // A bare date is the start of that day, local time.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const ms = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime() : Date.parse(s);
  if (!Number.isFinite(ms)) throw new Error(`"${s}" is not a time: give a date (2026-11-30), a time (2026-11-30T14:00), or how long ago (12h, 7d, 2w)`);
  return ms;
}
