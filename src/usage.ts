// callboard usage and the agents view's usage pane: what Callboard's sessions
// used and roughly cost, from the calls the watcher kept (usage_calls; see
// src/agents.ts), attributed to what Callboard knows of each launch: its
// task, initiative, client, role, agent, profile, harness, and template,
// and the task's phase when the call was made. The rules (classes, prices,
// phases, grouping) are in src/core/usage.ts. Costs are estimates from list
// prices, never a bill.
import { resolve } from 'node:path';
import { type DB, getSetting, logEvent, setSetting } from './db.ts';
import { nowIso } from './clock.ts';
import { all, q, type TaskRow } from './store.ts';
import { labelOf } from './docs.ts';
import { profileName, tokens } from './agents.ts';
import {
  type Call, type Dimension, type Period, type Price, type PriceEntry, type Row, CLASSES, CLASS_LABEL, PRICES_AS_OF,
  classShares, groupCalls, noTokens, pct, phaseAt, phaseTimeline, priceFor, priceTable, sumTokens, usd,
} from './core/usage.ts';

const PRICES_SETTING = 'usage_prices';

/** The prices the developer set, by model, with when. */
export function customPrices(db: DB): Record<string, { price: Price; at: string }> {
  try {
    return JSON.parse(getSetting(db, PRICES_SETTING, '{}')) as Record<string, { price: Price; at: string }>;
  } catch {
    return {};
  }
}

export function prices(db: DB): PriceEntry[] {
  return priceTable(customPrices(db));
}

/** config set price <model> ...: replaces the model's whole entry. */
export function setPrice(db: DB, model: string, price: Price): void {
  const all = customPrices(db);
  all[model] = { price, at: nowIso() };
  setSetting(db, PRICES_SETTING, JSON.stringify(all));
  logEvent(db, 'price-set', `price for ${model} set: ${JSON.stringify(price)}`);
}

/** config unset price <model>: false when the developer had set none. */
export function unsetPrice(db: DB, model: string): boolean {
  const all = customPrices(db);
  if (!(model in all)) return false;
  delete all[model];
  setSetting(db, PRICES_SETTING, JSON.stringify(all));
  logEvent(db, 'price-unset', `price for ${model} unset`);
  return true;
}

/** "input $4 · cache read $0.2 · … per million tokens". */
export function priceText(p: Price): string {
  const parts = CLASSES.filter((k) => p[k] !== undefined).map((k) => `${CLASS_LABEL[k]} $${p[k]}`);
  return parts.length ? `${parts.join(' · ')} per million tokens` : 'no prices';
}

export interface UsageQuery {
  /** Up to two levels. */
  by: Dimension[];
  per?: Period | null;
  /** Epoch ms; null for no bound. */
  since?: number | null;
  until?: number | null;
  /** Only this client's sessions. */
  client?: string | null;
}

interface CallRow {
  at: string;
  model: string;
  main: number;
  input: number;
  cache_read: number;
  cache_write: number;
  cache_write_1h: number;
  output: number;
  reasoning: number;
  task_id: string;
  role: string;
  agent_name: string;
  profile: string;
  harness: string;
  initiative_id: string;
  template: string | null;
  client: string;
  agent_type: string | null;
}

/** The calls in range, each attributed to its launch's task, role, and the rest, and to the task's phase when it was made. */
export function usageCalls(db: DB, o: UsageQuery): Call[] {
  const iso = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());
  const rows = all<CallRow>(db,
    `SELECT c.at, c.model, c.main, c.input, c.cache_read, c.cache_write, c.cache_write_1h, c.output, c.reasoning,
            p.task_id, p.role, p.agent_name, p.profile, p.harness, t.initiative_id, t.template, i.client, s.agent_type
     FROM usage_calls c JOIN launches l ON l.id = c.launch_id JOIN participants p ON p.id = l.participant_id
     JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     LEFT JOIN usage_subagents s ON s.path = c.path
     WHERE (? IS NULL OR c.at >= ?) AND (? IS NULL OR c.at < ?) AND (? IS NULL OR i.client = ?)`,
    iso(o.since), iso(o.since), iso(o.until), iso(o.until), o.client ?? null, o.client ?? null);
  const phases = new Map<string, ReturnType<typeof phaseTimeline>>();
  const labels = new Map<string, string>();
  const ms = (s: string | null) => (s ? Date.parse(s) : NaN);
  return rows.map((r) => {
    let marks = phases.get(r.task_id);
    if (!marks) {
      const subs = all<{ created_at: string }>(db, 'SELECT created_at FROM submissions WHERE task_id = ?', r.task_id).map((x) => ms(x.created_at));
      const reviews = all<{ written: string | null; seen_at: string; verdict: string | null }>(db,
        "SELECT written, seen_at, verdict FROM rounds WHERE task_id = ? AND role = 'reviewer'", r.task_id)
        .map((x) => ({ at: Number.isFinite(ms(x.written)) ? ms(x.written) : ms(x.seen_at), verdict: x.verdict }));
      marks = phaseTimeline({ submissions: subs.filter(Number.isFinite), reviews: reviews.filter((x) => Number.isFinite(x.at)) });
      phases.set(r.task_id, marks);
    }
    const lk = `${r.task_id}\0${r.role}`;
    if (!labels.has(lk)) {
      const t = q.task(db, r.task_id) as TaskRow | undefined;
      labels.set(lk, t ? labelOf(db, t, r.role as Parameters<typeof labelOf>[2]) : r.role);
    }
    const at = Date.parse(r.at);
    const t = noTokens();
    t.input = r.input;
    t.cacheRead = r.cache_read;
    t.cacheWrite = r.cache_write;
    t.cacheWrite1h = r.cache_write_1h;
    t.output = r.output;
    t.reasoning = r.reasoning;
    return {
      at, tokens: t,
      task: r.task_id, initiative: r.initiative_id, client: r.client, role: labels.get(lk)!, agent: r.agent_name,
      profile: profileName(resolve(r.profile)), harness: r.harness, model: r.model, template: r.template ?? 'none',
      phase: phaseAt(marks, at), subagent: r.main ? 'main session' : r.agent_type ?? 'subagent',
    };
  });
}

/** A report row as the console and --json give it. */
export interface UsageRow {
  keys: string[];
  calls: number;
  tokens: number;
  byClass: Record<string, number>;
  /** Estimated US dollars; costByClass gives each class's part. */
  cost: number;
  costByClass: Record<string, number>;
  /** Tokens of classes or models with no price, left out of cost. */
  unpriced: number;
  share: number | null;
  /** Each class's share of cost, in words: "cache read 61% · output 30%". */
  classes: string;
}

export interface UsageReport {
  /** Always true: every cost is an estimate from list prices, not a bill. */
  estimate: true;
  by: Dimension[];
  per: Period | null;
  since: string | null;
  until: string | null;
  client: string | null;
  total: UsageRow;
  rows: UsageRow[];
  /** Models in the report with no price at all. */
  noPrice: string[];
  /** The price each model in the report was costed at. */
  prices: { model: string; entry: string | null; price: Price | null; source: string | null }[];
  pricesAsOf: string;
  /** When the watcher last read the sessions' files. */
  readAt: string | null;
}

function toRow(r: Row): UsageRow {
  const byClass: Record<string, number> = {};
  const costByClass: Record<string, number> = {};
  for (const k of CLASSES) {
    byClass[k] = r.tokens[k];
    costByClass[k] = r.cost.byClass[k];
  }
  return { keys: r.keys, calls: r.calls, tokens: sumTokens(r.tokens), byClass, cost: r.cost.usd, costByClass, unpriced: r.cost.unpriced, share: r.share, classes: classShares(r.cost) };
}

export function usageReport(db: DB, o: UsageQuery): UsageReport {
  const table = prices(db);
  const calls = usageCalls(db, o);
  const { rows, total } = groupCalls(calls, o.by, o.per ?? null, table);
  const models = [...new Set(calls.map((c) => c.model))].sort();
  const used = models.map((m) => {
    const e = priceFor(table, m);
    return { model: m, entry: e?.model ?? null, price: e?.price ?? null, source: e?.source ?? null };
  });
  return {
    estimate: true, by: o.by, per: o.per ?? null,
    since: o.since === null || o.since === undefined ? null : new Date(o.since).toISOString(),
    until: o.until === null || o.until === undefined ? null : new Date(o.until).toISOString(),
    client: o.client ?? null,
    total: toRow(total), rows: rows.map(toRow),
    noPrice: used.filter((x) => !x.entry).map((x) => x.model),
    prices: used, pricesAsOf: PRICES_AS_OF,
    readAt: all<{ at: string | null }>(db, 'SELECT MAX(read_at) AS at FROM session_usage')[0]?.at ?? null,
  };
}

/** A row's cost as the developer reads it: an estimate, or that nothing in it has a price. */
export function costText(r: UsageRow): string {
  if (r.cost > 0) return `~${usd(r.cost)}`;
  return r.unpriced > 0 ? 'no price' : '$0';
}

/** "2026-11-30 14:05", local time, as days and weeks are. */
function localTime(iso: string): string {
  const d = new Date(iso);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** callboard usage. */
export function usageText(r: UsageReport): string {
  const out: string[] = [];
  const range = r.since || r.until
    ? `${r.since ? `from ${localTime(r.since)}` : 'from the start'} ${r.until ? `to ${localTime(r.until)}` : 'to now'}`
    : 'everything recorded';
  const levels = [...(r.per ? [r.per] : []), ...r.by];
  out.push(`Use and estimated cost · ${range}${r.client ? ` · client ${r.client}` : ''} · by ${levels.join(', then ')}`);
  out.push('Costs are estimates from list prices per token class, not a bill: callboard config show lists the prices, and callboard config set price changes one.');
  if (!r.total.calls) {
    out.push('');
    out.push(r.readAt ? '  No calls recorded in this range.' : '  No calls recorded yet: the watcher (callboard watch) reads the sessions\' transcripts and rollouts.');
    return out.join('\n');
  }
  const label = (row: UsageRow) => {
    const k = row.keys.at(-1)!;
    return r.per && row.keys.length === 1 ? (r.per === 'week' ? `week of ${k}` : k) : k;
  };
  const lines = [{ name: 'total', row: r.total, depth: 0 }, ...r.rows.map((row) => ({ name: label(row), row, depth: row.keys.length }))];
  const nameW = Math.max(...lines.map((l) => l.name.length + 2 * l.depth));
  const cols = lines.map((l) => [pct(l.row.share), costText(l.row), `${l.row.calls}`, tokens(l.row.tokens)]);
  const w = [0, 1, 2, 3].map((i) => Math.max(...cols.map((c) => c[i]!.length), ['share', 'est. cost', 'calls', 'tokens'][i]!.length));
  out.push('');
  out.push(`  ${''.padEnd(nameW)}  ${'share'.padStart(w[0]!)}  ${'est. cost'.padStart(w[1]!)}  ${'calls'.padStart(w[2]!)}  ${'tokens'.padStart(w[3]!)}  cost by token class`);
  lines.forEach((l, i) => {
    const c = cols[i]!;
    const unpriced = l.row.unpriced > 0 && l.row.cost > 0 ? ` (no price for ${tokens(l.row.unpriced)} tokens)` : '';
    out.push(`  ${`${'  '.repeat(Math.max(0, l.depth - 1))}${l.name}`.padEnd(nameW)}  ${c[0]!.padStart(w[0]!)}  ${c[1]!.padStart(w[1]!)}  ${c[2]!.padStart(w[2]!)}  ${c[3]!.padStart(w[3]!)}  ${l.row.classes}${unpriced}`.trimEnd());
  });
  if (r.noPrice.length) {
    out.push('');
    out.push(`No price for ${r.noPrice.join(', ')}: their tokens show, with no cost. callboard config set price <model> input=… output=… adds one.`);
  }
  return out.join('\n');
}

/** The price table, for config show. */
export function pricesText(db: DB): string[] {
  return prices(db).map((e) => `price ${e.model}: ${priceText(e.price)} (${e.source})`);
}
