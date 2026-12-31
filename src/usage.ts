// callboard usage and the agents view's usage pane: what Callboard's sessions
// used and roughly cost, from the calls the watcher kept (usage_calls; see
// src/agents.ts), attributed to what Callboard knows of each launch: its
// task, initiative, workspace, role, agent, profile, harness, and template,
// the task's phase when the call was made, and the turn it fell in, with
// the skills invoked in that turn (skill_uses). A turn is one participant's
// work from the prompt that started it (its launch, or a handoff) until the
// next. The rules (classes, prices, phases, turns, the pivot) are in
// src/core/usage.ts. Costs are estimates from list prices, never a bill.
import { resolve } from 'node:path';
import { type DB, getSetting, logEvent, setSetting } from './db.ts';
import { nowIso } from './clock.ts';
import { all, one, q, run, type TaskRow } from './store.ts';
import { labelOf } from './docs.ts';
import { planVerdicts } from './core/predict.ts';
import type { Verdict } from './core/thread.ts';
import { profileName, tokens } from './agents.ts';
import {
  type Call, type Cell, type Dimension, type Measure, type Period, type PhaseMark, type PivotRow, type Price, type PriceEntry, type Turn, type TurnEnd,
  type TurnSpan, type TurnStart, type Where, CALL_ONLY, CLASSES, CLASS_KEY, CLASS_LABEL, NONE, OTHER, PRICES_AS_OF, PRICE_PAGES, UNKNOWN_MODEL,
  classShares, costOf, measureOf, missingTurns, noTokens, pct, periodOf, phaseAt, phaseTimeline, pivot, priceFor, priceTable, spanAt, specError, sumTokens,
  turnSpans, usd,
} from './core/usage.ts';
import { shq } from './core/check.ts';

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

interface ModelRow {
  client: string;
  model: string;
  profile: string;
  harness: string;
  seen_at: string;
}

/** The models sessions used (a workspace's, or every one's) that no price covers and the developer has not dismissed, by model. */
function unpricedModels(db: DB, client?: string): Map<string, ModelRow[]> {
  const table = prices(db);
  const out = new Map<string, ModelRow[]>();
  for (const r of all<ModelRow>(db, `SELECT * FROM usage_models WHERE model NOT IN (SELECT model FROM price_dismissals) ${client ? 'AND client = ?' : ''} ORDER BY seen_at, client, model`, ...(client ? [client] : []))) {
    if (r.model === UNKNOWN_MODEL || !PRICE_PAGES[r.harness] || priceFor(table, r.model)) continue;
    out.set(r.model, [...(out.get(r.model) ?? []), r]);
  }
  return out;
}

/**
 * The [price] items: one per model that sessions used and no price covers.
 * Derived on each read, so a price, the developer's or a later built-in
 * one, clears it. The key names the model alone, so a second workspace on
 * it raises nothing new in the unscoped view, which pushes read.
 */
export function priceItems(db: DB, client?: string): { key: string; kind: string; initiative: string; task: string; at: string; text: string; action: string }[] {
  return [...unpricedModels(db, client)].map(([model, rows]) => {
    const page = PRICE_PAGES[rows[0]!.harness]!;
    const seen = rows.map((r) => `in workspace ${r.client} on profile ${profileName(r.profile)}`).join(', and ');
    return {
      key: `price:${model}`, kind: 'price', initiative: 'Model prices', task: '-', at: rows[0]!.seen_at,
      text: `${model} has no price, so callboard usage shows its tokens with no cost. It was seen ${seen}. ${page.provider} publishes its prices at ${page.url}`,
      action: `callboard config set price ${shq(model)} input=… output=… (dollars per million tokens; also cache-read=…, cache-write=…, cache-write-1h=…, reasoning=…); or leave it with no price: callboard price dismiss ${shq(model)}`,
    };
  });
}

/** price dismiss <model>: its [price] item never comes back. False when it has none. */
export function dismissPrice(db: DB, model: string): boolean {
  if (!unpricedModels(db).has(model)) return false;
  run(db, 'INSERT INTO price_dismissals (model, at) VALUES (?, ?)', model, nowIso());
  logEvent(db, 'price-dismissed', `the developer left ${model} with no price`);
  return true;
}

/** "input $4 · cache read $0.2 · … per million tokens". */
export function priceText(p: Price): string {
  const parts = CLASSES.filter((k) => p[k] !== undefined).map((k) => `${CLASS_LABEL[k]} $${p[k]}`);
  return parts.length ? `${parts.join(' · ')} per million tokens` : 'no prices';
}

export interface UsageQuery {
  /** Row dimensions, nested, outermost first (default: task). */
  rows?: Dimension[];
  /** The old name of rows. */
  by?: Dimension[];
  /** The old --per: a day or week dimension before the rows. */
  per?: Period | null;
  cols?: Dimension | null;
  where?: Where;
  measure?: Measure;
  top?: number | null;
  /** Coverage: the skill, when no row or column is the skill dimension. */
  skill?: string | null;
  /** Epoch ms; null for no bound. */
  since?: number | null;
  until?: number | null;
  /** Only this workspace's sessions. */
  client?: string | null;
}

interface CallRow {
  key: string;
  at: string;
  model: string;
  main: number;
  input: number;
  cache_read: number;
  cache_write: number;
  cache_write_1h: number;
  output: number;
  reasoning: number;
  participant_id: string;
  agent_type: string | null;
}

interface PartRow {
  id: string;
  task_id: string;
  role: string;
  agent_name: string;
  profile: string;
  harness: string;
  initiative_id: string;
  template: string | null;
  client: string;
}

const ms = (s: string | null | undefined): number => (s ? Date.parse(s) : NaN);
const iso = (x: number | null | undefined): string | null => (x === null || x === undefined ? null : new Date(x).toISOString());

/** A participant's turns, from its launches and the prompts Callboard sent it, ended by its rounds, submissions, and reports. */
function spansOf(db: DB, p: PartRow): TurnSpan[] {
  const starts: TurnStart[] = [
    ...all<{ requested_at: string; started_at: string | null }>(db, 'SELECT requested_at, started_at FROM launches WHERE participant_id = ?', p.id)
      .map((l) => ({ at: ms(l.started_at ?? l.requested_at), prompt: 'launch', round: null })),
    // When delivery started: a delivery recovered after a crash is stamped sent when it was recovered, after the session may have worked on it.
    ...all<{ kind: string; round: number | null; at: string | null }>(db,
      "SELECT kind, round, COALESCE(sending_at, sent_at) AS at FROM handoffs WHERE to_participant = ? AND status IN ('sent', 'uncertain')", p.id)
      .map((h) => ({ at: ms(h.at), prompt: h.kind, round: h.round })),
  ].filter((x) => Number.isFinite(x.at));
  const ends: TurnEnd[] = [
    ...all<{ n: number; written: string | null; seen_at: string }>(db, 'SELECT n, written, seen_at FROM rounds WHERE task_id = ? AND role = ? AND agent = ?', p.task_id, p.role, p.agent_name)
      .map((r) => ({ at: Number.isFinite(ms(r.written)) ? ms(r.written) : ms(r.seen_at), what: `round ${r.n}`, round: r.n })),
    ...all<{ commit_sha: string; created_at: string }>(db,
      'SELECT commit_sha, created_at FROM submissions WHERE task_id = ? AND (by_participant = ? OR (by_participant IS NULL AND ? = \'author\'))', p.task_id, p.id, p.role)
      .map((x) => ({ at: ms(x.created_at), what: `submitted ${x.commit_sha.slice(0, 10)}`, round: null })),
    ...all<{ at: string }>(db, 'SELECT at FROM reports WHERE by_participant = ?', p.id).map((x) => ({ at: ms(x.at), what: 'reported', round: null })),
  ].filter((x) => Number.isFinite(x.at));
  return turnSpans(starts, ends);
}

/**
 * The calls and turns in range, each attributed to its launch's task, role,
 * and the rest, to the task's phase when it was made (a turn: when it
 * started), and to the turn it fell in, with the skills invoked in that turn.
 */
export function usageData(db: DB, o: UsageQuery): { calls: Call[]; turns: Turn[] } {
  const parts = all<PartRow>(db,
    `SELECT p.id, p.task_id, p.role, p.agent_name, p.profile, p.harness, t.initiative_id, t.template, i.client
     FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE p.status <> 'external' AND (? IS NULL OR i.client = ?)`, o.client ?? null, o.client ?? null);
  const since = o.since ?? -Infinity;
  const until = o.until ?? Infinity;
  // Every call from the start of the range on: a turn that started in range has all its calls here, even those after it.
  const rows = all<CallRow>(db,
    `SELECT c.key, c.at, c.model, c.main, c.input, c.cache_read, c.cache_write, c.cache_write_1h, c.output, c.reasoning, l.participant_id, s.agent_type
     FROM usage_calls c JOIN launches l ON l.id = c.launch_id JOIN participants p ON p.id = l.participant_id
     JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     LEFT JOIN usage_subagents s ON s.path = c.path
     WHERE (? IS NULL OR c.at >= ?) AND (? IS NULL OR i.client = ?)`, iso(o.since), iso(o.since), o.client ?? null, o.client ?? null);
  const byPart = new Map<string, CallRow[]>();
  for (const r of rows) {
    let l = byPart.get(r.participant_id);
    if (!l) byPart.set(r.participant_id, (l = []));
    l.push(r);
  }
  const phases = new Map<string, PhaseMark[]>();
  const phasesOf = (task: string): PhaseMark[] => {
    let marks = phases.get(task);
    if (!marks) {
      const subs = all<{ id: number; revision: string; created_at: string; commit_sha: string; rounds_before: number; plan: number }>(db,
        'SELECT id, revision, created_at, commit_sha, rounds_before, plan FROM submissions WHERE task_id = ? ORDER BY id', task)
        .map((x) => ({ id: x.id, revision: x.revision, at: ms(x.created_at), commit: x.commit_sha, roundsBefore: x.rounds_before, plan: x.plan === 1 }));
      const stored = all<{ n: number; role: string; written: string | null; seen_at: string; verdict: string | null; commit_sha: string }>(db,
        'SELECT n, role, written, seen_at, verdict, commit_sha FROM rounds WHERE task_id = ? ORDER BY n', task);
      const onPlan = new Set(planVerdicts(stored.map((x) => ({ n: x.n, role: x.role, verdict: x.verdict as Verdict | null, commit: x.commit_sha, seenAt: x.seen_at })), subs, q.sentRequests(db, task)).values());
      const rounds = stored
        .map((x, i) => ({ plan: onPlan.has(i), role: x.role, at: Number.isFinite(ms(x.written)) ? ms(x.written) : ms(x.seen_at), verdict: x.verdict, commit: x.commit_sha }))
        .filter((x) => Number.isFinite(x.at));
      marks = phaseTimeline({
        submissions: subs.filter((x) => Number.isFinite(x.at)),
        reviews: rounds.filter((x) => x.role === 'reviewer'), replies: rounds.filter((x) => x.role === 'author'),
      });
      phases.set(task, marks);
    }
    return marks;
  };
  const calls: Call[] = [];
  const turns: Turn[] = [];
  for (const p of parts) {
    const mine = byPart.get(p.id) ?? [];
    const uses = all<{ skill: string; at: string; how: string }>(db, "SELECT skill, at, how FROM skill_uses WHERE participant_id = ? AND how IN ('observed', 'read')", p.id);
    // A participant with no call and no skill in range has no turn that did work in it. A skill with no call
    // still counts: its hook was recorded, and its transcript not (yet) read.
    if (!mine.length && !uses.some((u) => ms(u.at) >= since)) continue;
    const spans = spansOf(db, p);
    const t = q.task(db, p.task_id) as TaskRow | undefined;
    const base = {
      task: p.task_id, initiative: p.initiative_id, workspace: p.client,
      role: t ? labelOf(db, t, p.role as Parameters<typeof labelOf>[2]) : p.role,
      agent: p.agent_name, profile: profileName(resolve(p.profile)), harness: p.harness, template: p.template ?? NONE,
    };
    const marks = phasesOf(p.task_id);
    const skills: Set<string>[] = spans.map(() => new Set());
    const called: Set<string>[] = spans.map(() => new Set());
    for (const u of uses) {
      const i = spanAt(spans, ms(u.at));
      if (i < 0) continue;
      skills[i]!.add(u.skill);
      if (u.how !== 'read') called[i]!.add(u.skill);
    }
    const counts = spans.map(() => 0);
    const turnAttrs = spans.map((s) => ({ turn: `${p.id}#${s.n}`, prompt: s.prompt, round: s.round === null ? NONE : String(s.round) }));
    for (const r of mine) {
      const at = Date.parse(r.at);
      const i = spanAt(spans, at);
      if (i >= 0) counts[i]!++;
      if (at >= until) continue;
      const tk = noTokens();
      tk.input = r.input;
      tk.cacheRead = r.cache_read;
      tk.cacheWrite = r.cache_write;
      tk.cacheWrite1h = r.cache_write_1h;
      tk.output = r.output;
      tk.reasoning = r.reasoning;
      calls.push({
        key: r.key, at, tokens: tk,
        attrs: { ...base, model: r.model, phase: phaseAt(marks, at), subagent: r.main ? 'main session' : r.agent_type ?? 'subagent', ...(i >= 0 ? turnAttrs[i]! : { turn: NONE, prompt: NONE, round: NONE }) },
        skills: i >= 0 ? [...skills[i]!].sort() : [],
      });
    }
    spans.forEach((s, i) => {
      if (s.from < since || s.from >= until) return;
      turns.push({ id: turnAttrs[i]!.turn, at: s.from, attrs: { ...base, phase: phaseAt(marks, s.from), ...turnAttrs[i]! }, skills: [...skills[i]!].sort(), read: [...skills[i]!].filter((x) => !called[i]!.has(x)).sort(), calls: counts[i]!, ended: s.ended });
    });
  }
  calls.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  turns.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return { calls, turns };
}

/** A group as the console and --json give it. */
export interface UsageCell {
  calls: number;
  tokens: number;
  byClass: Record<string, number>;
  /** Estimated US dollars; costByClass gives each class's part. */
  cost: number;
  costByClass: Record<string, number>;
  /** Tokens of classes or models with no price, left out of cost. */
  unpriced: number;
  /** Coverage: the turns in the group, those that invoked the skill, and their share (null with no turns). */
  turns: number;
  hits: number;
  /** Of the hits, the turns that only read the skill's SKILL.md, and did not call it as a tool. */
  read: number;
  coverage: number | null;
  /** The measure's value. */
  value: number | null;
  /** The group's share of the whole slice's measure, 0 to 1; null for coverage, or for a cost when nothing in it, or in the slice, has a price. */
  share: number | null;
  /** Each class's share of cost, in words: "cache read 61% · output 30%". */
  classes: string;
}

export interface UsageRow extends UsageCell {
  keys: string[];
  /** One per column. */
  cells: UsageCell[];
}

export interface UsageReport {
  /** Always true: every cost is an estimate from list prices, not a bill. */
  estimate: true;
  /** The row dimensions, outermost first. */
  by: Dimension[];
  cols: Dimension | null;
  measure: Measure;
  top: number | null;
  where: Where;
  /** Coverage: the skill, when no row or column is the skill dimension. */
  skill: string | null;
  since: string | null;
  until: string | null;
  workspace: string | null;
  /** The column values, in order. */
  colKeys: string[];
  total: UsageRow;
  rows: UsageRow[];
  /**
   * The total by profile, largest first: one row per profile in the slice,
   * each with its share of the measure, for the line under the title.
   */
  profiles: UsageRow[];
  /** The values each dimension has in the slice, for completing a filter. */
  values: Partial<Record<Dimension, string[]>>;
  /** The skill dimension groups an additive measure: a turn's calls count under each skill invoked in it. */
  perSkill: boolean;
  /** Models in the report with no price at all. */
  noPrice: string[];
  /** The price each model in the report was costed at. */
  prices: { model: string; entry: string | null; price: Price | null; source: string | null }[];
  pricesAsOf: string;
  /** When the watcher last read the sessions' files. */
  readAt: string | null;
  /** Launches with calls in the report whose logs were deleted after their task closed: their use is as it was read before. */
  collected: { launches: number; bytes: number };
  /** That, in words, for the pane and the text; null when there are none. */
  collectedNote: string | null;
}

/** The rows a query asks for: rows, or by, after the period when per is set; task when it names none. */
export function rowDims(o: UsageQuery): Dimension[] {
  const named = o.rows ?? o.by ?? ['task'];
  return [...(o.per ? [o.per] : []), ...named.filter((d) => d !== o.per)];
}

/** Why a query cannot be answered, in words; null when it can. */
export function queryError(o: UsageQuery): string | null {
  return specError({ rows: rowDims(o), cols: o.cols ?? null, measure: o.measure ?? 'cost', top: o.top ?? null, where: o.where ?? {}, skill: o.skill ?? null });
}

/** The launches with a call in the query's range and workspace whose logs were deleted (src/sessionlogs.ts). */
function collectedIn(db: DB, o: UsageQuery): { launches: number; bytes: number } {
  const r = one<{ n: number; bytes: number | null }>(db,
    `SELECT COUNT(*) AS n, SUM(s.bytes) AS bytes FROM session_logs s
     JOIN launches l ON l.id = s.launch_id JOIN participants p ON p.id = l.participant_id
     JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE s.collected_at IS NOT NULL AND json_array_length(s.files) > 0 AND (? IS NULL OR i.client = ?)
       AND EXISTS (SELECT 1 FROM usage_calls c WHERE c.launch_id = s.launch_id AND (? IS NULL OR c.at >= ?) AND (? IS NULL OR c.at < ?))`,
    o.client ?? null, o.client ?? null, iso(o.since), iso(o.since), iso(o.until), iso(o.until));
  return { launches: r?.n ?? 0, bytes: r?.bytes ?? 0 };
}

/** The note on a report that counts sessions whose logs were deleted. */
export function collectedText(c: { launches: number }): string | null {
  if (!c.launches) return null;
  return `The logs of ${c.launches} ${c.launches === 1 ? 'session' : 'sessions'} in this range were deleted after ${c.launches === 1 ? 'its task' : 'their tasks'} closed: ${c.launches === 1 ? 'its' : 'their'} use is as Callboard read it before.`;
}

export function usageReport(db: DB, o: UsageQuery): UsageReport {
  const table = prices(db);
  const spec = { rows: rowDims(o), cols: o.cols ?? null, measure: o.measure ?? 'cost', top: o.top ?? null, where: o.where ?? {}, skill: o.skill ?? null };
  const err = specError(spec);
  if (err) throw new Error(err);
  const { calls, turns } = usageData(db, o);
  const pv = pivot(calls, turns, table, spec);
  const whole = measureOf(pv.total.total, spec.measure);
  const toCell = (c: Cell): UsageCell => {
    const byClass: Record<string, number> = {};
    const costByClass: Record<string, number> = {};
    for (const k of CLASSES) {
      byClass[k] = c.tokens[k];
      costByClass[k] = c.cost.byClass[k];
    }
    const value = measureOf(c, spec.measure);
    // A group with no priced tokens has no share of a cost: '—', not 0%.
    const share = spec.measure === 'coverage' || !whole || value === null || (spec.measure === 'cost' && c.cost.usd === 0 && c.cost.unpriced > 0) ? null : value / whole;
    return {
      calls: c.calls, tokens: sumTokens(c.tokens), byClass, cost: c.cost.usd, costByClass, unpriced: c.cost.unpriced,
      turns: c.turns, hits: c.hits, read: c.read, coverage: c.turns ? c.hits / c.turns : null, value, share, classes: classShares(c.cost),
    };
  };
  const toRow = (r: PivotRow): UsageRow => ({ keys: r.keys, ...toCell(r.total), cells: r.cells.map(toCell) });
  // The same slice by profile alone. Coverage across skills keeps them as columns, so a profile's
  // total is, as the grand total's is, the share of its turns that invoked any of them.
  const anySkill = spec.measure === 'coverage' && [...spec.rows, spec.cols].includes('skill');
  const byProfile = pivot(calls, turns, table, { ...spec, rows: ['profile'], cols: anySkill ? 'skill' : null, top: null });
  const models = [...new Set(calls.map((c) => c.attrs.model))].sort();
  const collected = collectedIn(db, o);
  const used = models.map((m) => {
    const e = priceFor(table, m);
    return { model: m, entry: e?.model ?? null, price: e?.price ?? null, source: e?.source ?? null };
  });
  return {
    estimate: true, by: spec.rows, cols: spec.cols, measure: spec.measure, top: spec.top, where: spec.where, skill: spec.skill,
    since: iso(o.since), until: iso(o.until), workspace: o.client ?? null,
    colKeys: pv.cols, total: toRow(pv.total), rows: pv.rows.map(toRow), values: pv.values,
    profiles: byProfile.rows.map((r) => ({ ...toRow(r), cells: [] })),
    perSkill: spec.measure !== 'coverage' && [...spec.rows, spec.cols].includes('skill'),
    noPrice: spec.measure === 'coverage' ? [] : used.filter((x) => !x.entry).map((x) => x.model),
    prices: used, pricesAsOf: PRICES_AS_OF,
    readAt: all<{ at: string | null }>(db, 'SELECT MAX(read_at) AS at FROM session_usage')[0]?.at ?? null,
    collected,
    collectedNote: collectedText(collected),
  };
}

/** A row's cost as the developer reads it: an estimate, or that nothing in it has a price. */
export function costText(r: { cost: number; unpriced: number }): string {
  if (r.cost > 0) return `~${usd(r.cost)}`;
  return r.unpriced > 0 ? 'no price' : '$0';
}

/** A cell's measure in words: "~$1.20", "42k", "7", "90% (9/10)"; "—" for coverage of no turns. */
export function cellText(c: UsageCell, m: Measure): string {
  if (m === 'cost') return c.calls ? costText(c) : '—';
  if (m === 'tokens') return c.calls ? tokens(c.tokens) : '—';
  if (m === 'calls') return c.calls ? String(c.calls) : '—';
  return c.turns ? `${pct(c.coverage)} (${c.hits}/${c.turns})` : '—';
}

/** "2026-11-30 14:05", local time, as days and weeks are. */
function localTime(at: string | number): string {
  const d = new Date(at);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "from … to …", or everything recorded. */
function rangeText(since: string | null, until: string | null): string {
  return since || until
    ? `${since ? `from ${localTime(since)}` : 'from the start'} ${until ? `to ${localTime(until)}` : 'to now'}`
    : 'everything recorded';
}

/** "role=author · harness=claude,codex". */
export function whereText(w: Where): string {
  return Object.entries(w).map(([d, vs]) => `${d}=${(vs ?? []).join(',')}`).join(' · ');
}

const MEASURE_LABEL: Record<Measure, string> = { cost: 'estimated cost', tokens: 'tokens', calls: 'calls', coverage: 'skill coverage' };

/** A value as a row or column shows it: a week is "week of" its Monday. */
function valueLabel(d: Dimension | undefined, v: string): string {
  return d === 'week' && v !== OTHER ? `week of ${v}` : v;
}

/**
 * The total as its title reads, the measure first: "est. cost ~$1.20 · 6
 * calls · 42k tokens", and what a partly priced estimate leaves out.
 */
export function totalText(c: UsageCell, m: Measure): string {
  if (m === 'coverage') return `skill coverage ${pct(c.coverage)} (${c.hits} of ${c.turns} turns${c.read ? `, ${c.read} by reading the skill's file` : ''})`;
  const cost = c.cost === 0 && c.unpriced > 0 ? 'no price' : `est. cost ${costText(c)}`;
  const parts = { cost, calls: `${c.calls} call${c.calls === 1 ? '' : 's'}`, tokens: `${tokens(c.tokens)} tokens` };
  const order: (keyof typeof parts)[] = m === 'cost' ? ['cost', 'calls', 'tokens'] : m === 'tokens' ? ['tokens', 'calls', 'cost'] : ['calls', 'tokens', 'cost'];
  const left = c.cost > 0 && c.unpriced > 0 ? ` (no price for ${tokens(c.unpriced)} tokens)` : '';
  return `${order.map((k) => parts[k]).join(' · ')}${left}`;
}

/** Each profile's part of the measure, and its share: "~/.claude ~$0.12 (80%) · ~/.codex ~$0.03 (20%)". */
export function profilesText(rows: UsageRow[], m: Measure): string {
  return rows.map((p) => `${p.keys[0]} ${cellText(p, m)}${p.share === null ? '' : ` (${pct(p.share)})`}`).join(' · ');
}

/** callboard usage. */
export function usageText(r: UsageReport): string {
  const out: string[] = [];
  const m = r.measure;
  const head = m === 'cost' ? 'Use and estimated cost' : m === 'coverage' ? `Skill coverage${r.skill ? ` of ${r.skill}` : r.where.skill?.length === 1 ? ` of ${r.where.skill[0]}` : ''}` : `Use in ${MEASURE_LABEL[m]}`;
  const parts = [head, rangeText(r.since, r.until), ...(r.workspace ? [`workspace ${r.workspace}`] : []),
    ...(r.by.length ? [`by ${r.by.join(', then ')}`] : []), ...(r.cols ? [`across ${r.cols}`] : []),
    ...(Object.keys(r.where).length ? [`where ${whereText(r.where)}`] : []), ...(r.top ? [`top ${r.top}`] : [])];
  out.push(parts.join(' · '));
  if (m === 'cost') out.push('Costs are estimates from list prices per token class, not a bill: callboard config show lists the prices, and callboard config set price changes one.');
  else if (m === 'coverage') out.push('Of the turns in each group, the share that invoked the skill, or read its SKILL.md. A turn runs from the prompt that started it (a launch or a handoff) until the next; a turn with no call and no skill is left out.');
  if (r.collectedNote) out.push(r.collectedNote);
  const empty = m === 'coverage' ? !r.total.turns : !r.total.calls;
  if (empty) {
    out.push('');
    out.push(m === 'coverage' ? '  No turns in this range.'
      : r.readAt ? '  No calls recorded in this range.' : '  No calls recorded yet: the watcher (callboard watch) reads the sessions\' transcripts and rollouts.');
    return out.join('\n');
  }
  const label = (row: UsageRow) => valueLabel(r.by[row.keys.length - 1], row.keys.at(-1)!);
  // The grand total is the title, above the table; across a column, the table keeps a total row of the column totals, set apart by a rule.
  const rows = r.rows.map((row) => ({ name: label(row), row, depth: row.keys.length }));
  const lines = r.cols ? [{ name: 'total', row: r.total, depth: 0 }, ...rows] : rows;
  const nameW = Math.max(...lines.map((l) => l.name.length + 2 * Math.max(0, l.depth - 1)));
  const name = (l: (typeof lines)[number]) => `${'  '.repeat(Math.max(0, l.depth - 1))}${l.name}`.padEnd(nameW);
  const title = [`Total: ${totalText(r.total, m)}`, `By profile: ${profilesText(r.profiles, m)}`];
  out.push('', ...title, '─'.repeat(Math.max(...title.map((t) => t.length))));
  if (r.cols) {
    const heads = [...r.colKeys.map((k) => valueLabel(r.cols!, k)), 'total'];
    const cells = lines.map((l) => [...l.row.cells.map((c) => cellText(c, m)), cellText(l.row, m)]);
    const w = heads.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i]!.length)));
    out.push(`  ${''.padEnd(nameW)}  ${heads.map((h, i) => h.padStart(w[i]!)).join('  ')}`);
    lines.forEach((l, i) => {
      out.push(`  ${name(l)}  ${cells[i]!.map((c, j) => c.padStart(w[j]!)).join('  ')}`.trimEnd());
      if (i === 0) out.push(`  ${'─'.repeat(nameW + w.reduce((s, x) => s + 2 + x, 0))}`);
    });
  } else if (m === 'coverage') {
    const cols = lines.map((l) => [pct(l.row.coverage), `${l.row.hits} of ${l.row.turns}`]);
    const w = [0, 1].map((i) => Math.max(...cols.map((c) => c[i]!.length), ['coverage', 'turns'][i]!.length));
    out.push(`  ${''.padEnd(nameW)}  ${'coverage'.padStart(w[0]!)}  ${'turns'.padStart(w[1]!)}`);
    lines.forEach((l, i) => out.push(`  ${name(l)}  ${cols[i]![0]!.padStart(w[0]!)}  ${cols[i]![1]!.padStart(w[1]!)}`));
  } else {
    const cols = lines.map((l) => [pct(l.row.share), costText(l.row), `${l.row.calls}`, tokens(l.row.tokens)]);
    const w = [0, 1, 2, 3].map((i) => Math.max(...cols.map((c) => c[i]!.length), ['share', 'est. cost', 'calls', 'tokens'][i]!.length));
    out.push(`  ${''.padEnd(nameW)}  ${'share'.padStart(w[0]!)}  ${'est. cost'.padStart(w[1]!)}  ${'calls'.padStart(w[2]!)}  ${'tokens'.padStart(w[3]!)}  cost by token class`);
    lines.forEach((l, i) => {
      const c = cols[i]!;
      const unpriced = l.row.unpriced > 0 && l.row.cost > 0 ? ` (no price for ${tokens(l.row.unpriced)} tokens)` : '';
      out.push(`  ${name(l)}  ${c[0]!.padStart(w[0]!)}  ${c[1]!.padStart(w[1]!)}  ${c[2]!.padStart(w[2]!)}  ${c[3]!.padStart(w[3]!)}  ${l.row.classes}${unpriced}`.trimEnd());
    });
  }
  if (r.perSkill) {
    out.push('');
    out.push('A turn\'s calls count under each skill invoked in it, so the skills add up to more than the total; none is the turns that invoked no skill.');
  }
  if (m === 'coverage' && (r.by.includes('skill') || r.cols === 'skill')) {
    out.push('');
    out.push('A total over skills is the share of turns that invoked any of them.');
  }
  if (r.noPrice.length && m === 'cost') {
    out.push('');
    out.push(`No price for ${r.noPrice.join(', ')}: their tokens show, with no cost. callboard config set price <model> input=… output=… adds one.`);
  }
  return out.join('\n');
}

/** The turns in the query's slice that did not invoke a skill, oldest first. */
export function missingReport(db: DB, o: UsageQuery, skill: string): { skill: string; since: string | null; until: string | null; where: Where; turns: number; missing: Turn[] } {
  const { turns } = usageData(db, o);
  const where = o.where ?? {};
  const worked = missingTurns(turns, where, '\0all');
  return { skill, since: iso(o.since), until: iso(o.until), where, turns: worked.length, missing: missingTurns(turns, where, skill) };
}

/** callboard usage --list-missing. */
export function missingText(r: ReturnType<typeof missingReport>): string {
  const out = [`Turns that did not invoke ${r.skill} · ${rangeText(r.since, r.until)}${Object.keys(r.where).length ? ` · where ${whereText(r.where)}` : ''}: ${r.missing.length} of ${r.turns}`];
  if (!r.missing.length) return out.join('\n');
  const heads = ['task', 'role', 'phase', 'round', 'prompt', 'started', 'ended', 'turn'];
  const rows = r.missing.map((t) => [t.attrs.task, t.attrs.role, t.attrs.phase, t.attrs.round, t.attrs.prompt, localTime(t.at), t.ended ?? '—', t.id]);
  const w = heads.map((h, i) => Math.max(h.length, ...rows.map((x) => x[i]!.length)));
  out.push('');
  for (const x of [heads, ...rows]) out.push(`  ${x.map((c, i) => c.padEnd(w[i]!)).join('  ')}`.trimEnd());
  return out.join('\n');
}

/** The export's columns: one row per call and token class (or per turn), with every attribute. */
export const EXPORT_CALL_COLUMNS = ['at', 'call', 'task', 'initiative', 'workspace', 'role', 'agent', 'profile', 'harness', 'model', 'template', 'phase', 'subagent',
  'turn', 'prompt', 'round', 'skills', 'day', 'week', 'class', 'tokens', 'est_cost_usd'] as const;
export const EXPORT_TURN_COLUMNS = ['at', 'turn', 'task', 'initiative', 'workspace', 'role', 'agent', 'profile', 'harness', 'template', 'phase',
  'prompt', 'round', 'ended', 'skills', 'skills_read', 'day', 'week', 'calls'] as const;

/**
 * callboard usage export: the slice's calls, one record per call and token
 * class it used, or its turns. Attributes and counts only, never text.
 * est_cost_usd is null for a class with no price. A filter on class keeps
 * those classes; one on skill keeps the calls in turns that invoked it.
 */
export function usageExport(db: DB, o: UsageQuery, what: 'calls' | 'turns'): Record<string, string | number | null>[] {
  const where = o.where ?? {};
  const { calls, turns } = usageData(db, o);
  const has = (vals: string[], d: Dimension) => !where[d] || vals.some((v) => where[d]!.includes(v));
  const out: Record<string, string | number | null>[] = [];
  if (what === 'turns') {
    const callOnly = (Object.keys(where) as Dimension[]).find((d) => CALL_ONLY.includes(d));
    if (callOnly) throw new Error(`a turn has no ${callOnly}: leave ${CALL_ONLY.join(', ')} out of the filters of an export of turns`);
    for (const t of turns) {
      if (!t.calls && !t.skills.length) continue;
      const a = t.attrs as Record<string, string>;
      const vals = (d: Dimension): string[] => d === 'day' || d === 'week' ? [periodOf(t.at, d)] : d === 'skill' ? (t.skills.length ? t.skills : [NONE]) : [a[d] || NONE];
      if (!(Object.keys(where) as Dimension[]).every((d) => has(vals(d), d))) continue;
      out.push({ at: new Date(t.at).toISOString(), turn: t.id, task: a['task']!, initiative: a['initiative']!, workspace: a['workspace']!, role: a['role']!, agent: a['agent']!,
        profile: a['profile']!, harness: a['harness']!, template: a['template']!, phase: a['phase']!, prompt: a['prompt']!, round: a['round']!, ended: t.ended,
        skills: t.skills.join(';'), skills_read: t.read.join(';'), day: periodOf(t.at, 'day'), week: periodOf(t.at, 'week'), calls: t.calls });
    }
    return out;
  }
  const table = prices(db);
  for (const c of calls) {
    const a = c.attrs as Record<string, string>;
    const vals = (d: Dimension): string[] => d === 'day' || d === 'week' ? [periodOf(c.at, d)] : d === 'skill' ? (c.skills.length ? c.skills : [NONE]) : [a[d] || NONE];
    if (!(Object.keys(where) as Dimension[]).every((d) => d === 'class' || has(vals(d), d))) continue;
    const entry = priceFor(table, c.attrs.model);
    const cost = costOf(c.tokens, entry);
    for (const k of CLASSES) {
      if (!c.tokens[k] || !has([CLASS_KEY[k]], 'class')) continue;
      out.push({ at: new Date(c.at).toISOString(), call: c.key, task: a['task']!, initiative: a['initiative']!, workspace: a['workspace']!, role: a['role']!, agent: a['agent']!,
        profile: a['profile']!, harness: a['harness']!, model: a['model']!, template: a['template']!, phase: a['phase']!, subagent: a['subagent']!,
        turn: a['turn']!, prompt: a['prompt']!, round: a['round']!, skills: c.skills.join(';'), day: periodOf(c.at, 'day'), week: periodOf(c.at, 'week'),
        class: CLASS_KEY[k], tokens: c.tokens[k], est_cost_usd: entry?.price[k] === undefined ? null : cost.byClass[k] });
    }
  }
  return out;
}

/** Records as CSV (RFC 4180): a header, then a line per record. */
export function toCsv(cols: readonly string[], rows: Record<string, string | number | null>[]): string {
  const cell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
}

/** The price table, for config show. */
export function pricesText(db: DB): string[] {
  return prices(db).map((e) => `price ${e.model}: ${priceText(e.price)} (${e.source})`);
}
