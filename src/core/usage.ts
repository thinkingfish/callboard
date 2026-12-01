// What sessions use and roughly cost: the pure rules behind `callboard usage`
// and the agents view's usage pane. Token classes, the price table, the
// phases of a task, and grouping. No I/O: src/usage.ts reads the calls and
// the task's rounds from the database and hands them here.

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
export const PRICES_AS_OF = '2026-11-30';

/**
 * Published list prices, per million tokens, for the models Callboard's
 * sessions use, as of PRICES_AS_OF. Standard tier and the shortest context
 * tier: Claude Haiku 5.5 bills prompts over 100k tokens at $0.50 / $2.50,
 * which this does not model. Codex's reasoning is billed as output.
 * `callboard config set price` overrides any of them.
 */
export const DEFAULT_PRICES: Record<string, Price> = {
  'claude-fable-5-2': { input: 8, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16, output: 40 },
  'claude-fable-5-1': { input: 10, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20, output: 50 },
  'claude-opus-5-5': { input: 4, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8, output: 20 },
  'claude-sonnet-5-5': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4, output: 10 },
  'claude-haiku-5-5': { input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2, output: 0.5 },
  'gpt-6-astra': { input: 10, cacheRead: 1, cacheWrite: 12.5, output: 50, reasoning: 50 },
};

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
  /** When each revision was submitted, in ms. */
  submissions: number[];
  /** Each reviewer round, in ms, with its verdict. */
  reviews: { at: number; verdict: string | null }[];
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
 * one with findings. From then on is the follow-up (journal, PR body, PR),
 * and a later submission (a catch-up) is part of it.
 */
export function phaseTimeline(i: PhaseInputs): PhaseMark[] {
  const reviews = [...i.reviews].sort((a, b) => a.at - b.at);
  const lastFindings = reviews.map((r) => r.verdict).lastIndexOf('findings');
  const converged = reviews.slice(lastFindings + 1).find((r) => r.verdict === 'converged')?.at ?? Infinity;
  const out: PhaseMark[] = [{ from: -Infinity, phase: IMPLEMENTATION }];
  let k = 0;
  for (const s of [...i.submissions].sort((a, b) => a - b)) if (s < converged) out.push({ from: s, phase: reviewPhase(++k) });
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

// ---------------------------------------------------------------- grouping

/** What use can be grouped by. */
export const DIMENSIONS = ['task', 'initiative', 'client', 'role', 'agent', 'profile', 'harness', 'model', 'template', 'phase', 'subagent'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export const PERIODS = ['day', 'week'] as const;
export type Period = (typeof PERIODS)[number];

/** One response's use, with what it is attributed to. */
export interface Call extends Record<Dimension, string> {
  at: number;
  tokens: Tokens;
}

export interface Row {
  /** The value of each level's dimension, outermost first; a period first when grouped per day or week. A subtotal row has fewer keys than the levels. */
  keys: string[];
  calls: number;
  tokens: Tokens;
  cost: Cost;
  /** This row's share of the whole report's estimated cost, 0 to 1; null when nothing in it, or in the report, has a price. */
  share: number | null;
}

/** The local day (YYYY-MM-DD) of a time, or the Monday its week starts on. */
export function periodOf(at: number, per: Period): string {
  const d = new Date(at);
  if (per === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The calls grouped by period (when `per` is set) and then by each
 * dimension in `by`, in order, with their tokens, estimated cost, and share
 * of the whole. Every level has its rows: a group's subtotal comes first,
 * then its subgroups. At each level, periods are in time order, phases in
 * the order they happen, and anything else by cost, largest first (tokens
 * where nothing is priced).
 */
export function groupCalls(calls: Call[], by: Dimension[], per: Period | null, table: PriceEntry[]): { rows: Row[]; total: Row } {
  const groups = new Map<string, Row>();
  const total: Row = { keys: [], calls: 0, tokens: noTokens(), cost: noCost(), share: null };
  const prices = new Map<string, PriceEntry | null>();
  for (const c of calls) {
    if (!prices.has(c.model)) prices.set(c.model, priceFor(table, c.model));
    const cost = costOf(c.tokens, prices.get(c.model)!);
    const keys = [...(per ? [periodOf(c.at, per)] : []), ...by.map((d) => c[d])];
    const into = [total];
    for (let i = 1; i <= keys.length; i++) {
      const id = JSON.stringify(keys.slice(0, i));
      let g = groups.get(id);
      if (!g) groups.set(id, (g = { keys: keys.slice(0, i), calls: 0, tokens: noTokens(), cost: noCost(), share: null }));
      into.push(g);
    }
    for (const r of into) {
      r.calls++;
      addTokens(r.tokens, c.tokens);
      addCost(r.cost, cost);
    }
  }
  const rows = [...groups.values()];
  // A group with no priced tokens has no share of a cost: '—', not 0%.
  for (const r of [...rows, total]) r.share = total.cost.usd > 0 && !(r.cost.usd === 0 && r.cost.unpriced > 0) ? r.cost.usd / total.cost.usd : null;
  const weight = (keys: string[]) => {
    const r = groups.get(JSON.stringify(keys))!;
    return r.cost.usd * 1e12 + sumTokens(r.tokens);
  };
  const dims: (Dimension | 'period')[] = [...(per ? ['period' as const] : []), ...by];
  rows.sort((a, b) => {
    const len = Math.min(a.keys.length, b.keys.length);
    for (let i = 0; i < len; i++) {
      const x = a.keys[i]!;
      const y = b.keys[i]!;
      if (x === y) continue;
      const d = dims[i];
      if (d === 'period') return x.localeCompare(y);
      if (d === 'phase') return phaseRank(x) - phaseRank(y) || x.localeCompare(y);
      return weight(b.keys.slice(0, i + 1)) - weight(a.keys.slice(0, i + 1)) || x.localeCompare(y, undefined, { numeric: true });
    }
    return a.keys.length - b.keys.length;
  });
  return { rows, total };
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
