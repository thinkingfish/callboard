// What sessions use and roughly cost (src/core/usage.ts, src/usage.ts, and
// the calls src/agents.ts keeps), from fixture transcripts, subagent
// transcripts, and rollouts written into a temp profile. Days and weeks are
// local time, so this file runs in UTC.
process.env['TZ'] = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectUsage, launchUsage } from '../src/agents.ts';
import { useClockSource } from '../src/clock.ts';
import { openDb, type DB } from '../src/db.ts';
import { all, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import {
  claudeTokens, codexTokens, costOf, measureOf, missingTurns, noTokens, parsePrice, parseWhen, parseWhere, periodOf, phaseAt, phaseTimeline, pivot, priceFor,
  priceTable, spanAt, specError, sumTokens, turnSpans, usd,
  type AttrDim, type Call, type Dimension, type Pivot, type PivotSpec, type Tokens, type Turn, type Where,
} from '../src/core/usage.ts';
import {
  EXPORT_CALL_COLUMNS, EXPORT_TURN_COLUMNS, costText, missingReport, missingText, prices, setPrice, toCsv, totalText, unsetPrice, usageData, usageExport, usageReport, usageText,
} from '../src/usage.ts';
import { attention, type AttentionItem } from '../src/view.ts';
import { recordObservedSkill } from '../src/docs.ts';
import { ownHome, tempDir } from './helpers.ts';

const T = (iso: string) => Date.parse(iso);
const tok = (t: Partial<Tokens>): Tokens => ({ ...noTokens(), ...t });
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a} is not ${b}`);

test('built-in prices: each model sessions use today has an entry of its own, and no model borrows a related one\'s', () => {
  const table = priceTable({});
  const astra = { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40, reasoning: 40 };
  const want: Record<string, Partial<Tokens>> = {
    'gpt-6.3-astra': astra, 'gpt-6.2-astra': astra,
    'gpt-6.2-sol': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10, reasoning: 10 },
    'claude-opus-5-6': { input: 4, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8, output: 20 },
    'claude-sonnet-5-6': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4, output: 10 },
  };
  for (const [model, price] of Object.entries(want)) {
    const e = priceFor(table, model);
    assert.equal(e?.model, model, `${model} has an entry of its own`);
    assert.deepEqual(e!.price, price, model);
  }
  // With one of two related models missing from the table, it has no price: never the other's.
  for (const [a, b] of [['gpt-6.2-astra', 'gpt-6-astra'], ['gpt-6.2-astra', 'gpt-6.2-sol'], ['gpt-6.2-sol', 'gpt-6.2-astra']]) {
    assert.equal(priceFor(table.filter((x) => x.model !== a), a!), null, `${a} is not ${b}`);
  }
});

test('a Claude response\'s classes: the transcript\'s cache write split, or 1-hour in a session and 5-minute in a subagent', () => {
  const split = { input_tokens: 5, cache_read_input_tokens: 40000, cache_creation_input_tokens: 3000, output_tokens: 300,
    cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 } };
  assert.deepEqual(claudeTokens(split, true), tok({ input: 5, cacheRead: 40000, cacheWrite: 1000, cacheWrite1h: 2000, output: 300 }));
  assert.deepEqual(claudeTokens(split, false), tok({ input: 5, cacheRead: 40000, cacheWrite: 1000, cacheWrite1h: 2000, output: 300 }), 'the split decides, wherever it is');
  const bare = { input_tokens: 2, cache_creation_input_tokens: 1000, output_tokens: 10 };
  assert.deepEqual(claudeTokens(bare, true), tok({ input: 2, cacheWrite1h: 1000, output: 10 }));
  assert.deepEqual(claudeTokens(bare, false), tok({ input: 2, cacheWrite: 1000, output: 10 }));
});

test('Codex\'s classes: cached input and cache writes come out of input, reasoning out of output, and a bare total is input', () => {
  assert.deepEqual(codexTokens({ input_tokens: 2491137, cached_input_tokens: 2381696, cache_write_input_tokens: 0, output_tokens: 6417, reasoning_output_tokens: 364, total_tokens: 2497554 }),
    tok({ input: 109441, cacheRead: 2381696, output: 6053, reasoning: 364 }));
  assert.deepEqual(codexTokens({ total_tokens: 65000 }), tok({ input: 65000 }));
});

test('prices: published by default, the developer\'s replace a model whole, a dated ID matches its model, and a class or model with no price is counted apart', () => {
  const table = priceTable({ 'gpt-6-astra': { price: { input: 5, output: 25 }, at: '2026-11-30T09:00:00.000Z' } });
  assert.equal(priceFor(table, 'claude-opus-5-5')!.source, 'published list price as of 2026-12-23');
  assert.equal(priceFor(table, 'claude-opus-5-5-20261101')!.model, 'claude-opus-5-5');
  assert.equal(priceFor(table, 'claude-opus-5-5[1m]')!.model, 'claude-opus-5-5');
  assert.equal(priceFor(table, 'gpt-6-astra-mini'), null, 'another model with the same start is not this one');
  assert.equal(priceFor(table, 'fake-opus'), null);
  const mine = priceFor(table, 'gpt-6-astra')!;
  assert.deepEqual([mine.price, mine.source], [{ input: 5, output: 25 }, 'set by you on 2026-11-30']);
  const c = costOf(tok({ input: 1_000_000, cacheRead: 1_000_000, output: 2_000_000 }), mine);
  assert.equal(c.usd, 5 + 50);
  assert.equal(c.unpriced, 1_000_000, 'the developer\'s entry has no cache read price');
  assert.deepEqual(costOf(tok({ input: 7 }), null), { usd: 0, byClass: noTokens(), unpriced: 7 });
  assert.deepEqual(parsePrice(['input=4', 'cache-read=0.2', 'cache-write-1h=8']), { input: 4, cacheRead: 0.2, cacheWrite1h: 8 });
  assert.throws(() => parsePrice(['inputs=4']), /a price is one of input, cache-read/);
  assert.throws(() => parsePrice(['input=-1']), /0 or more/);
  assert.throws(() => parsePrice([]), /name at least one price/);
  assert.equal(usd(0.0190081), '$0.019');
  assert.equal(usd(12.345), '$12.35');
});

const clock = (h: string) => T(`2026-11-30T${h}:00Z`);
/** Submissions that are no plans, each of a commit of its own. */
const subs = (...at: string[]) => at.map((h) => ({ at: clock(h), commit: h, plan: false }));

test('phases: implementation, a round per submission until the review converges, then the follow-up, which a catch-up does not end', () => {
  const marks = phaseTimeline({
    submissions: subs('10:10', '10:45', '11:30'),
    reviews: [{ at: clock('10:38'), verdict: 'findings', commit: 'c' }, { at: clock('11:00'), verdict: 'converged', commit: 'c' }, { at: clock('11:35'), verdict: 'converged', commit: 'c' }],
  });
  const at = (iso: string) => phaseAt(marks, T(iso));
  assert.deepEqual(['10:00', '10:10', '10:44', '10:45', '10:59', '11:00', '11:31', '12:00'].map((h) => at(`2026-11-30T${h}:00Z`)),
    ['implementation', 'review 1', 'review 1', 'review 2', 'review 2', 'follow-up', 'follow-up', 'follow-up']);
  // Findings after a convergence reopen the review: the follow-up starts at the convergence after them.
  const reopened = phaseTimeline({
    submissions: subs('10:10', '11:10'),
    reviews: [{ at: clock('10:20'), verdict: 'converged', commit: 'c' }, { at: clock('10:40'), verdict: 'findings', commit: 'c' }, { at: clock('11:20'), verdict: 'converged', commit: 'c' }],
  });
  assert.deepEqual(['10:30', '11:15', '11:25'].map((h) => phaseAt(reopened, T(`2026-11-30T${h}:00Z`))), ['review 1', 'review 2', 'follow-up']);
  assert.deepEqual(phaseTimeline({ submissions: [], reviews: [] }), [{ from: -Infinity, phase: 'implementation' }], 'a solo task is all implementation');
});

/** The phase at each time of a task whose plan (commit P) was submitted at 10:10. */
const planned = (later: ReturnType<typeof subs>, reviews: [string, string, string][], at: string[], replies: [string, string][] = []) => {
  const marks = phaseTimeline({
    submissions: [{ at: clock('10:10'), commit: 'P', plan: true }, ...later],
    reviews: reviews.map(([h, verdict, commit]) => ({ at: clock(h), verdict, commit })),
    replies: replies.map(([h, commit]) => ({ at: clock(h), commit })),
  });
  return at.map((h) => phaseAt(marks, clock(h)));
};

test('phases of a plan: from its convergence to the next submission is implementation, and the follow-up waits for the implementation to converge', () => {
  assert.deepEqual(planned(subs('10:30'), [['10:20', 'converged', 'P'], ['10:40', 'converged', '10:30']], ['10:00', '10:15', '10:25', '10:35', '10:45']),
    ['implementation', 'review 1', 'implementation', 'review 2', 'follow-up']);
  // Findings on the implementation, answered in a round.
  assert.deepEqual(planned(subs('10:30'), [['10:20', 'converged', 'P'], ['10:40', 'findings', '10:30'], ['10:50', 'converged', 'Q']], ['10:25', '10:45', '10:55']),
    ['implementation', 'review 2', 'follow-up']);
  assert.deepEqual(planned([], [['10:20', 'converged', 'P']], ['10:25', '12:00']), ['implementation', 'implementation'], 'not submitted yet');
  // A review of the plan that goes on past a converged round ends at its last one.
  assert.deepEqual(planned([], [['10:20', 'converged', 'P'], ['10:30', 'findings', 'Q'], ['10:40', 'converged', 'R']], ['10:25', '10:35', '10:45']), ['review 1', 'review 1', 'implementation']);
});

test('phases of an implementation submitted while its plan was reviewed: it is under review until it converges itself', () => {
  assert.deepEqual(planned(subs('10:15'), [['10:20', 'converged', 'P'], ['10:40', 'converged', '10:15']], ['10:12', '10:18', '10:30', '10:45']),
    ['review 1', 'review 2', 'review 2', 'follow-up']);
  // The plan converges at the commit of the author's round that answered findings on it, which no submission names.
  assert.deepEqual(planned(subs('10:35'), [['10:20', 'findings', 'P'], ['10:40', 'converged', 'Q'], ['10:50', 'converged', '10:35']], ['10:32', '10:37', '10:45', '10:55'], [['10:30', 'Q']]),
    ['review 1', 'review 2', 'review 2', 'follow-up']);
});

/** A call with every attribute; skills are those of its turn. */
const call = (key: string, task: string, phase: string, model: string, at: string, t: Partial<Tokens>, o: Partial<Record<AttrDim, string>> = {}, skills: string[] = []): Call => ({
  key, at: T(at), tokens: tok(t), skills,
  attrs: { task, phase, model, initiative: 'a', workspace: 'acme', role: 'author', agent: 'x', profile: '~/p', harness: 'claude', template: 'pair', subagent: 'main session',
    turn: `${task}.author#1`, prompt: 'launch', round: 'none', ...o },
});
const CALLS = [
  call('k1', 'a.1', 'review 1', 'claude-opus-5-5', '2026-11-30T10:00:00Z', { output: 1_000_000 }, { role: 'reviewer', harness: 'codex' }, ['pr-guide']), // $20
  call('k2', 'a.1', 'implementation', 'claude-opus-5-5', '2026-11-29T10:00:00Z', { input: 1_000_000 }, {}, ['pr-guide', 'technical-prose']), // $4
  call('k3', 'a.2', 'implementation', 'claude-opus-5-5', '2026-11-30T10:00:00Z', { output: 2_000_000, cacheRead: 1_000_000 }), // $40 + $0.2
  call('k4', 'a.2', 'implementation', 'fake-model', '2026-11-30T11:00:00Z', { input: 500 }),
];
const spec = (o: Partial<PivotSpec>): PivotSpec => ({ rows: ['task'], cols: null, measure: 'cost', top: null, where: {}, ...o });
const keysOf = (p: Pivot) => p.rows.map((r) => r.keys);
const row = (p: Pivot, ...keys: string[]) => p.rows.find((r) => JSON.stringify(r.keys) === JSON.stringify(keys))!;

test('the pivot: nested rows with subtotals before their subgroups, phases in order, the rest by the measure', () => {
  const table = priceTable({});
  const p = pivot(CALLS, [], table, spec({ rows: ['task', 'phase'] }));
  assert.deepEqual(keysOf(p), [['a.2'], ['a.2', 'implementation'], ['a.1'], ['a.1', 'implementation'], ['a.1', 'review 1']]);
  near(p.total.total.cost.usd, 64.2, 'the total');
  assert.equal(p.total.total.cost.unpriced, 500);
  assert.equal(p.total.total.calls, 4);
  near(row(p, 'a.1').total.cost.usd, 24, 'a subtotal');
  // By day: in time order, whatever the cost.
  assert.deepEqual(keysOf(pivot(CALLS, [], table, spec({ rows: ['day', 'task'] }))), [['2026-11-29'], ['2026-11-29', 'a.1'], ['2026-11-30'], ['2026-11-30', 'a.2'], ['2026-11-30', 'a.1']]);
  // Each measure ranks by itself: by calls a.2 and a.1 tie at 2, then by tokens.
  assert.deepEqual(keysOf(pivot(CALLS, [], table, spec({ measure: 'calls' }))), [['a.2'], ['a.1']]);
  assert.deepEqual(keysOf(pivot(CALLS, [], table, spec({ rows: ['model'], measure: 'tokens' }))), [['claude-opus-5-5'], ['fake-model']]);
  assert.deepEqual(keysOf(pivot(CALLS, [], table, spec({ rows: [] }))), [], 'no rows: the total alone');
  assert.equal(periodOf(T('2026-12-02T10:00:00Z'), 'week'), '2026-11-30', 'a week starts on Monday');
  assert.equal(periodOf(T('2026-11-29T23:00:00Z'), 'week'), '2026-11-23');
  const now = T('2026-11-30T12:00:00Z');
  assert.equal(parseWhen('7d', now), T('2026-11-23T12:00:00Z'));
  assert.equal(parseWhen('2026-11-30', now), T('2026-11-30T00:00:00Z'));
  assert.throws(() => parseWhen('last week', now), /is not a time/);
});

test('the pivot: token class across, with a total column; a call counts once in a row however many classes it used', () => {
  const p = pivot(CALLS, [], priceTable({}), spec({ rows: ['task'], cols: 'class', measure: 'tokens' }));
  assert.deepEqual(p.cols, ['input', 'cache-read', 'output'], 'classes in their own order, only those used');
  const a2 = row(p, 'a.2');
  assert.deepEqual(a2.cells.map((c) => sumTokens(c.tokens)), [500, 1_000_000, 2_000_000]);
  assert.equal(a2.total.calls, 2, 'k3 used two classes and counts once');
  assert.deepEqual(a2.cells.map((c) => c.calls), [1, 1, 1]);
  near(pivot(CALLS, [], priceTable({}), spec({ rows: ['task'], cols: 'class' })).total.cells[1]!.cost.usd, 0.2, 'cache read\'s cost, across');
  assert.deepEqual(p.total.cells.map((c) => sumTokens(c.tokens)), [1_000_500, 1_000_000, 3_000_000]);
});

test('the pivot: filters on several dimensions, several values of one, and a class or skill filter', () => {
  const table = priceTable({});
  const by = (where: Where, rows: Dimension[] = ['task']) => pivot(CALLS, [], table, spec({ rows, where, measure: 'calls' }));
  assert.equal(by({ task: ['a.1'], phase: ['implementation'] }).total.total.calls, 1);
  assert.equal(by({ phase: ['implementation', 'review 1'], harness: ['claude'] }).total.total.calls, 3);
  assert.equal(by({ model: ['nope'] }).total.total.calls, 0);
  const cls = pivot(CALLS, [], table, spec({ rows: ['task'], cols: 'class', where: { class: ['output'] }, measure: 'tokens' }));
  assert.deepEqual([cls.cols, sumTokens(cls.total.total.tokens)], [['output'], 3_000_000], 'a class filter keeps only that class\'s tokens');
  const skill = pivot(CALLS, [], table, spec({ rows: ['skill'], where: { skill: ['technical-prose'] } }));
  assert.deepEqual([keysOf(skill), skill.total.total.calls], [[['technical-prose']], 1], 'a skill filter keeps the calls in turns that invoked it, under that skill alone');
  assert.deepEqual(by({ task: ['a.1'] }).values.phase, ['implementation', 'review 1'], 'the values in the slice, for completion');
  assert.deepEqual(parseWhere(['role=author', 'harness=claude,codex', 'role=reviewer']), { role: ['author', 'reviewer'], harness: ['claude', 'codex'] });
  assert.throws(() => parseWhere(['size=3']), /"size" is not a dimension/);
  assert.throws(() => parseWhere(['role']), /a filter is <dimension>=<value>/);
});

test('the pivot: --top folds the rest of each level into other, counted once; skill rows count a call under each of its skills', () => {
  const table = priceTable({});
  const more = [...CALLS, call('k5', 'a.3', 'implementation', 'claude-opus-5-5', '2026-11-30T12:00:00Z', { input: 1000 }),
    call('k6', 'a.4', 'implementation', 'claude-opus-5-5', '2026-11-30T12:00:00Z', { input: 10 })];
  const p = pivot(more, [], table, spec({ rows: ['task', 'model'], top: 1, measure: 'calls' }));
  assert.deepEqual(keysOf(p), [['a.2'], ['a.2', 'claude-opus-5-5'], ['a.2', 'other'], ['other'], ['other', 'claude-opus-5-5']]);
  assert.equal(row(p, 'other').total.calls, 4, 'a.1, a.3, and a.4');
  const cols = pivot(more, [], table, spec({ rows: ['model'], cols: 'task', top: 2, measure: 'calls' }));
  assert.deepEqual(cols.cols, ['a.2', 'a.1', 'other'], 'a.2 and a.1 tie on calls; a.2 has more tokens');
  assert.equal(cols.total.cells[2]!.calls, 2);
  // k2's turn invoked two skills: it counts under both, and once in the total.
  const s = pivot(CALLS, [], table, spec({ rows: ['skill', 'task'] }));
  assert.deepEqual(keysOf(s), [['none'], ['none', 'a.2'], ['pr-guide'], ['pr-guide', 'a.1'], ['technical-prose'], ['technical-prose', 'a.1']]);
  near(row(s, 'pr-guide').total.cost.usd, 24, 'pr-guide: k1 and k2');
  near(row(s, 'technical-prose').total.cost.usd, 4, 'technical-prose: k2');
  near(s.total.total.cost.usd, 64.2, 'the total counts k2 once');
  const folded = pivot(CALLS, [], table, spec({ rows: ['skill'], top: 1, measure: 'calls' }));
  assert.deepEqual(keysOf(folded), [['none'], ['other']]);
  assert.equal(row(folded, 'other').total.calls, 2, 'k2 is in both folded skills, and counts once in other');
});

test('turns: from each prompt until the next, labeled by the round it wrote or the one its prompt names, and what ended it', () => {
  const spans = turnSpans(
    [{ at: 30, prompt: 'findings', round: 2 }, { at: 0, prompt: 'launch', round: null }, { at: 60, prompt: 'journal', round: null }],
    [{ at: 20, what: 'submitted r1', round: null }, { at: 40, what: 'round 3', round: 3 }, { at: 45, what: 'submitted r2', round: null }],
  );
  assert.deepEqual(spans, [
    { n: 1, from: 0, to: 30, prompt: 'launch', round: null, ended: 'submitted r1' },
    { n: 2, from: 30, to: 60, prompt: 'findings', round: 3, ended: 'round 3' },
    { n: 3, from: 60, to: Infinity, prompt: 'journal', round: null, ended: null },
  ]);
  assert.deepEqual([-5, 0, 29, 30, 59, 60, 1e9].map((x) => spanAt(spans, x)), [0, 0, 0, 1, 1, 2, 2], 'before the first start is the first turn');
  assert.equal(spanAt([], 5), -1);
});

test('coverage: of the turns in each group, the share that invoked the skill; a turn with no call is left out; --list-missing', () => {
  const turn = (id: string, role: string, phase: string, skills: string[], calls = 3, at = '2026-11-30T10:00:00Z'): Turn => ({
    id, at: T(at), skills, read: [], calls, ended: null,
    attrs: { task: 'a.1', initiative: 'a', workspace: 'acme', role, agent: 'x', profile: '~/p', harness: 'claude', template: 'pair', phase, turn: id, prompt: 'launch', round: 'none' },
  });
  const turns = [
    turn('t1', 'author', 'follow-up', ['pr-guide']), turn('t2', 'author', 'follow-up', ['pr-guide', 'engineering-journal']),
    turn('t3', 'author', 'follow-up', [], 5, '2026-11-30T09:00:00Z'), turn('t4', 'author', 'implementation', ['engineering-journal']),
    turn('t5', 'reviewer', 'review 1', ['review-guide']), turn('t6', 'reviewer', 'review 1', [], 0),
  ];
  const table = priceTable({});
  const p = pivot([], turns, table, spec({ rows: ['role', 'phase'], cols: 'skill', measure: 'coverage' }));
  assert.deepEqual(p.cols, ['engineering-journal', 'pr-guide', 'review-guide']);
  const fu = row(p, 'author', 'follow-up');
  assert.deepEqual(fu.cells.map((c) => [c.hits, c.turns]), [[1, 3], [2, 3], [0, 3]], 'pr-guide in 2 of 3 follow-up turns');
  assert.deepEqual([fu.total.hits, fu.total.turns], [2, 3], 'the total column: turns that invoked any of the skills');
  assert.deepEqual([row(p, 'reviewer').cells[2]!.hits, row(p, 'reviewer').cells[2]!.turns], [1, 1], 't6 made no call: left out');
  const one = pivot([], turns, table, spec({ rows: ['phase'], measure: 'coverage', where: { skill: ['pr-guide'], role: ['author'] } }));
  assert.deepEqual(one.rows.map((r) => [r.keys[0], measureOf(r.total, 'coverage')]), [['implementation', 0], ['follow-up', 2 / 3]],
    'one skill named in a filter: its coverage; the filter does not drop the turns that skipped it');
  assert.equal(specError(spec({ measure: 'coverage' })), 'coverage needs a skill: put skill in the rows or columns, or name one skill to filter on (skill=<name>)');
  assert.match(specError(spec({ rows: ['model', 'skill'], measure: 'coverage' }))!, /coverage counts turns, which have no model/);
  assert.match(specError(spec({ rows: ['task'], cols: 'task' }))!, /task is named twice/);
  assert.deepEqual(missingTurns(turns, { phase: ['follow-up'], skill: ['x'] }, 'pr-guide').map((t) => t.id), ['t3']);
  assert.deepEqual(missingTurns(turns, {}, 'review-guide').map((t) => t.id), ['t3', 't1', 't2', 't4'], 'oldest first; t6 did no work');
});

// ---------------------------------------------------------------- reading, and the report

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const reply = (id: string, at: string, model: string, usage: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  line({ type: 'assistant', timestamp: at, requestId: `req_${id}`, ...extra, message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'RESPONSE TEXT' }], usage } });
const count = (at: string, total: Record<string, number>) => line({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: total, model_context_window: 258400 } } });
const turn = (at: string, model: string) => line({ timestamp: at, type: 'turn_context', payload: { model, effort: 'high', collaboration_mode: { settings: { developer_instructions: 'INSTRUCTIONS TEXT' } } } });

interface World {
  db: DB;
  c: Ctx;
  dir: string;
  transcript: string;
  subagent: string;
  rollout: string;
  setNow: (iso: string) => void;
}

/**
 * Workspace acme: task a.1 (template pair) with a Claude author, whose session
 * ran a subagent, and a Codex reviewer; three submissions and three reviewer
 * rounds. Workspace other: task o.1, whose author's transcript has one reply.
 */
function world(t: Parameters<typeof tempDir>[0]): World {
  const dir = tempDir(t);
  ownHome(t, join(dir, 'home'));
  let now = T('2026-11-30T12:00:00Z');
  useClockSource({ nowMs: () => now, sleep: () => {} });
  t.after(() => useClockSource(null));
  const claude = join(dir, 'claude');
  const codex = join(dir, 'codex');
  const other = join(dir, 'claude-other');
  const project = join(claude, 'projects', '-w');
  const subDir = join(project, 's-1', 'subagents');
  mkdirSync(subDir, { recursive: true });
  mkdirSync(join(codex, 'sessions', '2026', '11', '30'), { recursive: true });
  mkdirSync(join(other, 'projects', '-o'), { recursive: true });

  const transcript = join(project, 's-1.jsonl');
  writeFileSync(transcript, [
    line({ type: 'user', timestamp: '2026-11-30T10:00:00.000Z', message: { role: 'user', content: 'PROMPT TEXT' } }),
    // One response written twice, its output growing: counted once, at the larger count.
    reply('msg_a', '2026-11-30T10:00:05.000Z', 'claude-opus-5-5', { input_tokens: 2, cache_read_input_tokens: 30000, cache_creation_input_tokens: 1000, output_tokens: 10 }),
    reply('msg_a', '2026-11-30T10:00:06.000Z', 'claude-opus-5-5', { input_tokens: 2, cache_read_input_tokens: 30000, cache_creation_input_tokens: 1000, output_tokens: 250 }),
    // The subagent's response, also here as a sidechain line (an older layout), later and with less output.
    reply('msg_x', '2026-11-30T10:20:05.000Z', 'claude-haiku-5-5', { input_tokens: 100, output_tokens: 40 }, { isSidechain: true }),
    reply('msg_b', '2026-11-30T10:30:00.000Z', 'claude-opus-5-5', { input_tokens: 5, cache_read_input_tokens: 40000, cache_creation_input_tokens: 3000, output_tokens: 300,
      cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 } }),
    // In both files at the same time: the session's own file has it.
    reply('msg_t', '2026-11-30T10:50:00.000Z', 'claude-opus-5-5', { input_tokens: 7, output_tokens: 3 }),
    reply('msg_s', '2026-11-30T10:51:00.000Z', '<synthetic>', { input_tokens: 0, output_tokens: 0 }),
  ].join(''));
  const subagent = join(subDir, 'agent-a1.jsonl');
  writeFileSync(subagent, [
    reply('msg_x', '2026-11-30T10:20:00.000Z', 'claude-haiku-5-5', { input_tokens: 100, cache_creation_input_tokens: 500, output_tokens: 120 }, { isSidechain: true, agentId: 'a1' }),
    reply('msg_t', '2026-11-30T10:50:00.000Z', 'claude-opus-5-5', { input_tokens: 7, output_tokens: 9 }, { isSidechain: true, agentId: 'a1' }),
  ].join(''));
  writeFileSync(join(subDir, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'code-reviewer', description: 'Review the diff', toolUseId: 'toolu_1', model: 'claude-haiku-5-5' }));

  const rollout = join(codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T10-30-00-thread-1.jsonl');
  writeFileSync(rollout, [
    line({ timestamp: '2026-11-30T10:30:00.000Z', type: 'session_meta', payload: { id: 'thread-1', cwd: '/w' } }),
    turn('2026-11-30T10:30:01.000Z', 'gpt-6-astra'),
    count('2026-11-30T10:35:00.000Z', { input_tokens: 20000, cached_input_tokens: 15000, cache_write_input_tokens: 0, output_tokens: 600, reasoning_output_tokens: 100, total_tokens: 20600 }),
    // The same total again (a rate-limit update): nothing new.
    count('2026-11-30T10:50:00.000Z', { input_tokens: 20000, cached_input_tokens: 15000, cache_write_input_tokens: 0, output_tokens: 600, reasoning_output_tokens: 100, total_tokens: 20600 }),
    turn('2026-11-30T11:04:00.000Z', 'gpt-6-astra-mini'),
    count('2026-11-30T11:05:00.000Z', { input_tokens: 50000, cached_input_tokens: 40000, cache_write_input_tokens: 0, output_tokens: 1000, reasoning_output_tokens: 300, total_tokens: 51000 }),
  ].join(''));
  const otherTranscript = join(other, 'projects', '-o', 's-9.jsonl');
  writeFileSync(otherTranscript, reply('msg_o', '2026-11-30T10:00:00.000Z', 'claude-opus-5-5', { input_tokens: 1_000_000 }));

  const db = openDb(':memory:');
  const at = '2026-11-30T09:00:00.000Z';
  run(db, 'INSERT INTO clients (name, claude_profile, codex_profile) VALUES (?, ?, ?)', 'acme', claude, codex);
  run(db, 'INSERT INTO clients (name, claude_profile) VALUES (?, ?)', 'other', other);
  for (const [ini, cl] of [['a', 'acme'], ['o', 'other']] as const) {
    run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', ini, ini, cl, at);
    run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at, template) VALUES (?, ?, ?, 'b', ?, 'pair')", `${ini}.1`, ini, `/r/${ini}`, at);
  }
  const part = (id: string, task: string, role: string, harness: string, profile: string, launch: number, session: string) => {
    run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, state_at, adapter_ref, harness_session)
      VALUES (?, ?, ?, ?, '/w', ?, ?, 'running', 'idle', ?, ?, ?)`, id, task, role, harness, `${harness}-${role}`, profile, at, `ref-${id}`, session);
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (?, ?, 'confirmed', ?, ?, ?, ?)", launch, id, `ref-${id}`, session, at, at);
  };
  part('a.1.author', 'a.1', 'author', 'claude', claude, 1, 's-1');
  part('a.1.reviewer', 'a.1', 'reviewer', 'codex', codex, 2, 'thread-1');
  part('o.1.author', 'o.1', 'author', 'claude', other, 3, 's-9');
  const hook = (launch: number, path: string) =>
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES (?, ?, ?, 'claude', 'SessionStart', ?)", `h${launch}`, at, launch, JSON.stringify({ transcript_path: path }));
  hook(1, transcript);
  hook(3, otherTranscript);
  for (const [i, s] of ['10:10', '10:45', '11:30'].entries()) {
    run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('a.1', ?, ?, '[]', ?, ?)", `r${i}`, `c${i}`, i, `2026-11-30T${s}:00.000Z`);
  }
  for (const [n, s, verdict] of [[2, '10:38', 'findings'], [4, '11:00', 'converged'], [6, '11:35', 'converged']] as const) {
    run(db, "INSERT INTO rounds (task_id, n, agent, role, verdict, commit_sha, hash, written, seen_at) VALUES ('a.1', ?, 'codex-reviewer', 'reviewer', ?, 'c', 'h', ?, ?)",
      n, verdict, `2026-11-30T${s}:00.000Z`, `2026-11-30T${s}:30.000Z`);
  }
  const adapter = { sessions: () => new Map(), attachCommand: (r: string) => `tmux attach -t '=${r}'` } as unknown as TmuxAdapter;
  return { db, c: { db, adapter, out: () => {} }, dir, transcript, subagent, rollout, setNow: (iso) => { now = T(iso); } };
}

interface CallRow {
  key: string;
  launch_id: number;
  path: string;
  main: number;
  at: string;
  model: string;
  input: number;
  cache_read: number;
  cache_write: number;
  cache_write_1h: number;
  output: number;
  reasoning: number;
}

test('each response counts once across lines and files, at its largest counts, in the file with its earliest line; subagents and Codex classes are kept; no text', (t) => {
  const w = world(t);
  collectUsage(w.c);
  const calls = all<CallRow>(w.db, 'SELECT * FROM usage_calls ORDER BY at');
  const by = new Map(calls.map((c) => [c.key, c]));
  assert.equal(calls.length, 7, 'msg_a, msg_x, msg_b, msg_t, two Codex counts, and the other workspace\'s reply; no synthetic message');
  const a = by.get('claude:msg_a')!;
  assert.deepEqual([a.input, a.cache_read, a.cache_write, a.cache_write_1h, a.output, a.main, a.at], [2, 30000, 0, 1000, 250, 1, '2026-11-30T10:00:05.000Z']);
  const x = by.get('claude:msg_x')!;
  assert.deepEqual([x.path, x.main, x.at, x.model, x.input, x.cache_write, x.cache_write_1h, x.output], [w.subagent, 0, '2026-11-30T10:20:00.000Z', 'claude-haiku-5-5', 100, 500, 0, 120],
    'the subagent\'s file has the earlier line; the larger output is kept; a sidechain\'s cache writes are 5-minute in either file');
  const b = by.get('claude:msg_b')!;
  assert.deepEqual([b.cache_write, b.cache_write_1h], [1000, 2000]);
  const tie = by.get('claude:msg_t')!;
  assert.deepEqual([tie.path, tie.main, tie.output], [w.transcript, 1, 9], 'a tie goes to the session\'s own file, with the larger output');
  const codex = calls.filter((c) => c.key.startsWith('codex:'));
  assert.deepEqual(codex.map((c) => [c.model, c.input, c.cache_read, c.output, c.reasoning, c.launch_id]),
    [['gpt-6-astra', 5000, 15000, 500, 100, 2], ['gpt-6-astra-mini', 5000, 25000, 200, 200, 2]], 'each count\'s new tokens, at the turn\'s model');
  assert.deepEqual(all<Record<string, unknown>>(w.db, 'SELECT launch_id, agent_type, description FROM usage_subagents').map((r) => ({ ...r })), [{ launch_id: 1, agent_type: 'code-reviewer', description: 'Review the diff' }]);
  const stored = JSON.stringify([calls, all(w.db, 'SELECT * FROM session_usage'), all(w.db, 'SELECT * FROM usage_subagents')]);
  assert.doesNotMatch(stored.replaceAll(w.dir, ''), /TEXT/, 'no prompt, response, or instruction text is kept');

  // Read again after more is written: only what was appended, and a response's later line raises its counts.
  appendFileSync(w.subagent, reply('msg_x', '2026-11-30T10:20:09.000Z', 'claude-haiku-5-5', { input_tokens: 100, cache_creation_input_tokens: 500, output_tokens: 180 }, { isSidechain: true }));
  w.setNow('2026-11-30T12:00:31Z');
  collectUsage(w.c);
  assert.equal(one(w.db, "SELECT output FROM usage_calls WHERE key = 'claude:msg_x'").output, 180);
  assert.equal(one(w.db, 'SELECT COUNT(*) AS n FROM usage_calls').n, 7);
  // A reading kept by an earlier version is read again from the start, and changes no count.
  run(w.db, "UPDATE session_usage SET state = json_remove(state, '$.v')");
  w.setNow('2026-11-30T12:01:02Z');
  collectUsage(w.c);
  assert.deepEqual(all<CallRow>(w.db, 'SELECT * FROM usage_calls ORDER BY at').map((c) => [c.key, c.output]), calls.map((c) => [c.key, c.key === 'claude:msg_x' ? 180 : c.output]));
});

function one(db: DB, sql: string): Record<string, number> {
  return all<Record<string, number>>(db, sql)[0]!;
}

test('the report: by phase and role, by subagent, with estimated cost, share, no price, and lanes', (t) => {
  const w = world(t);
  collectUsage(w.c);
  const r = usageReport(w.db, { by: ['phase', 'role'], client: 'acme' });
  const cost = (k: string[]) => r.rows.find((x) => JSON.stringify(x.keys) === JSON.stringify(k));
  assert.deepEqual(r.rows.map((x) => x.keys), [
    ['implementation'], ['implementation', 'author'],
    ['review 1'], ['review 1', 'reviewer'], ['review 1', 'author'],
    ['review 2'], ['review 2', 'author'],
    ['follow-up'], ['follow-up', 'reviewer'],
  ]);
  // Opus: input $4, cache read $0.2, 5m write $5, 1h write $8, output $20; Haiku $0.1, $0.01, $0.125, $0.2, $0.5; GPT-6 Astra $10, $1, $12.5, output and reasoning $50.
  near(cost(['implementation', 'author'])!.cost, (2 * 4 + 30000 * 0.2 + 1000 * 8 + 250 * 20) / 1e6, 'msg_a');
  near(cost(['review 1', 'author'])!.cost, (100 * 0.1 + 500 * 0.125 + 120 * 0.5 + 5 * 4 + 40000 * 0.2 + 1000 * 5 + 2000 * 8 + 300 * 20) / 1e6, 'msg_x and msg_b');
  near(cost(['review 1', 'reviewer'])!.cost, (5000 * 10 + 15000 * 1 + 500 * 50 + 100 * 50) / 1e6, 'the first Codex count');
  near(cost(['review 2', 'author'])!.cost, (7 * 4 + 9 * 20) / 1e6, 'msg_t');
  const late = cost(['follow-up', 'reviewer'])!;
  assert.deepEqual([late.cost, late.unpriced, late.tokens, late.calls], [0, 30400, 30400, 1], 'a model with no price: its tokens, and no cost');
  assert.deepEqual(r.noPrice, ['gpt-6-astra-mini']);
  assert.equal(r.estimate, true);
  assert.equal(r.total.calls, 6, 'the other workspace\'s call is not in acme\'s report');
  near(r.rows.reduce((s, x) => s + (x.keys.length === 1 ? x.share ?? 0 : 0), 0), 1, 'the phases\' shares');
  assert.match(cost(['review 1', 'reviewer'])!.classes, /^input 53% · output 26% · cache read 16% · reasoning 5%$/);

  const subs = usageReport(w.db, { by: ['subagent', 'model'], client: 'acme' });
  assert.deepEqual(subs.rows.filter((x) => x.keys.length === 2).map((x) => x.keys),
    [['main session', 'gpt-6-astra'], ['main session', 'claude-opus-5-5'], ['main session', 'gpt-6-astra-mini'], ['code-reviewer', 'claude-haiku-5-5']]);

  // The full view has every workspace; a workspace's has only its own.
  assert.deepEqual(usageReport(w.db, { by: ['workspace'] }).rows.map((x) => x.keys[0]), ['other', 'acme']);
  assert.deepEqual(usageReport(w.db, { by: ['workspace'], client: 'other' }).rows.map((x) => x.keys[0]), ['other']);
  assert.deepEqual(usageReport(w.db, { by: ['task'], client: 'acme', since: T('2026-11-30T11:00:00Z') }).total.calls, 1, '--since');
  assert.deepEqual(usageReport(w.db, { by: ['task'], client: 'acme', until: T('2026-11-30T10:30:00Z') }).total.calls, 2, '--until, before it');

  const text = usageText(r);
  assert.match(text, /^Use and estimated cost · everything recorded · workspace acme · by phase, then role\nCosts are estimates from list prices per token class, not a bill/);
  // The grand total is the title above the table, its measure first, with each profile's share under it and a rule under both.
  const [claudeP, codexP] = [join(w.dir, 'claude'), join(w.dir, 'codex')];
  assert.deepEqual(r.profiles.map((x) => x.keys), [[codexP], [claudeP]], 'each profile in the slice, by its measure');
  near(r.profiles.reduce((s, x) => s + x.cost, 0), r.total.cost, 'the profiles\' costs sum to the total');
  assert.equal(r.profiles.reduce((s, x) => s + x.calls, 0), r.total.calls, 'and their calls');
  near(r.profiles.reduce((s, x) => s + x.share!, 0), 1, 'and their shares');
  const title = text.split('\n\n')[1]!.split('\n');
  assert.match(title[0]!, /^Total: est\. cost ~\$0\.15 · 6 calls · \d+k tokens \(no price for 30k tokens\)$/);
  assert.equal(title[1], `By profile: ${r.profiles.map((x) => `${x.keys[0]} ${costText(x)} (${Math.round(x.share! * 100)}%)`).join(' · ')}`);
  assert.match(title[2]!, /^─+$/, 'a rule between the total and the table');
  assert.match(title[3]!, /^ +share +est\. cost +calls +tokens +cost by token class$/, 'then the table');
  assert.doesNotMatch(text, /\n {2}total /, 'no row named total in the table');
  const one = { ...r.total, calls: 1, tokens: 42000, cost: 0, unpriced: 42000 };
  assert.equal(totalText(one, 'cost'), 'no price · 1 call · 42k tokens', 'one call; a total with no price says so, not "est. cost no price"');
  assert.equal(totalText(one, 'tokens'), '42k tokens · 1 call · no price');
  const mixed = { ...r.total, calls: 2, tokens: 50000, cost: 1, unpriced: 40000 };
  assert.equal(totalText(mixed, 'cost'), 'est. cost ~$1.00 · 2 calls · 50k tokens (no price for 40k tokens)', 'a partly priced total says what its estimate leaves out');
  assert.equal(totalText(mixed, 'calls'), '2 calls · 50k tokens · est. cost ~$1.00 (no price for 40k tokens)');
  assert.match(text, /\n {2}implementation +13% +~\$0\.019 +1 +31k +cache write 1h 42% · cache read 32% · output 26%/);
  assert.match(text, /\n {4}reviewer +— +no price +1 +30k\n/, 'nested under its phase; no price, its tokens shown');
  assert.match(text, /\n {2}follow-up +— +no price/);
  assert.match(text, /No price for gpt-6-astra-mini: their tokens show, with no cost\. callboard config set price <model>/);
  assert.match(usageText(usageReport(w.db, { by: ['task'], client: 'acme', per: 'week' })), /\n {2}week of 2026-11-30 +100% /);

  // The developer's price: it applies at once, and unsetting it goes back to none.
  setPrice(w.db, 'gpt-6-astra-mini', { input: 1, cacheRead: 0.1, output: 4, reasoning: 4 });
  near(usageReport(w.db, { by: ['model'], client: 'acme' }).rows.find((x) => x.keys[0] === 'gpt-6-astra-mini')!.cost, (5000 * 1 + 25000 * 0.1 + 200 * 4 + 200 * 4) / 1e6, 'priced');
  assert.equal(priceFor(prices(w.db), 'gpt-6-astra-mini')!.source.startsWith('set by you on '), true);
  assert.equal(unsetPrice(w.db, 'gpt-6-astra-mini'), true);
  assert.equal(unsetPrice(w.db, 'gpt-6-astra-mini'), false);
  assert.deepEqual(usageReport(w.db, { by: ['model'], client: 'acme' }).noPrice, ['gpt-6-astra-mini']);
});

test('the agents view and the quota panes count each response once, as the report does', (t) => {
  const w = world(t);
  collectUsage(w.c);
  const byRole = usageReport(w.db, { by: ['role'], client: 'acme' }).rows;
  for (const [launch, role] of [[1, 'author'], [2, 'reviewer']] as const) {
    const u = launchUsage(w.db, launch)!;
    assert.equal(u.total, byRole.find((r) => r.keys[0] === role)!.tokens, `launch ${launch}'s total`);
    assert.equal(Object.values(u.buckets).reduce((s, n) => s + n, 0), u.total, `launch ${launch}'s buckets`);
  }
  // msg_x and msg_t are in both of the author's files: once each.
  assert.equal(launchUsage(w.db, 1)!.total, 31252 + 720 + 43305 + 16);
  assert.equal(launchUsage(w.db, 1)!.context, 7 + 0 + 0, 'the context is the session\'s own latest reply\'s, never a subagent\'s');
});

test('a Codex count that starts again is a new call, on the watcher\'s next read and on a read from the start', (t) => {
  const w = world(t);
  collectUsage(w.c);
  const reviewer = () => usageReport(w.db, { by: ['role'], client: 'acme' }).rows.find((r) => r.keys[0] === 'reviewer')!;
  assert.deepEqual([reviewer().calls, reviewer().tokens], [2, 51000]);
  // The thread resumes with a new count, which reaches 20600 again: a total the first count had.
  appendFileSync(w.rollout, count('2026-11-30T11:40:00.000Z', { input_tokens: 20000, cached_input_tokens: 15000, output_tokens: 600, reasoning_output_tokens: 100, total_tokens: 20600 }));
  w.setNow('2026-11-30T12:00:31Z');
  collectUsage(w.c);
  assert.deepEqual([reviewer().calls, reviewer().tokens], [3, 71600]);
  run(w.db, "UPDATE session_usage SET state = json_remove(state, '$.v')");
  w.setNow('2026-11-30T12:01:02Z');
  collectUsage(w.c);
  assert.deepEqual([reviewer().calls, reviewer().tokens], [3, 71600], 'read again from the start: the same three');
  assert.equal(launchUsage(w.db, 2)!.total, 71600);
});

test('a launch older than a week is read once, a few a pass, so a report covers it', (t) => {
  const w = world(t);
  run(w.db, "UPDATE participants SET status = 'ended'");
  w.setNow('2026-12-20T12:00:00Z');
  collectUsage(w.c);
  assert.equal(one(w.db, 'SELECT COUNT(*) AS n FROM usage_calls').n, 7, 'all three launches, read by the backfill');
  assert.equal(one(w.db, "SELECT CAST(value AS INTEGER) AS v FROM settings WHERE key = 'usage_backfill_launch_v4'").v, 3);
  // Read once: what is appended later to an old session is not read again.
  appendFileSync(w.transcript, reply('msg_late', '2026-12-20T11:00:00.000Z', 'claude-opus-5-5', { input_tokens: 1 }));
  w.setNow('2026-12-20T12:01:00Z');
  collectUsage(w.c);
  assert.equal(one(w.db, 'SELECT COUNT(*) AS n FROM usage_calls').n, 7);
});

/**
 * The prompts Callboard sent in the world's task, the author's reply round,
 * and the skills each session invoked: the author's through the hook, the
 * reviewer's as MCP calls in its rollout (one not a skill, one failed).
 */
function withTurns(w: World): void {
  const handoff = (to: string, kind: string, round: number | null, at: string, sent = at) =>
    run(w.db, "INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at, sending_at, sent_at) VALUES ('a.1', ?, ?, ?, 'b', ?, 0, 'PROMPT TEXT', 'sent', ?, ?, ?)",
      `${kind}:${at}`, kind, to, round, at, at, sent);
  handoff('a.1.reviewer', 'first-review', null, '2026-11-30T10:11:00.000Z');
  // Callboard stopped mid-delivery, and recovered it as sent at 10:52: the session was working on it from 10:39.
  handoff('a.1.author', 'findings', 2, '2026-11-30T10:39:00.000Z', '2026-11-30T10:52:00.000Z');
  handoff('a.1.reviewer', 're-review', null, '2026-11-30T10:46:00.000Z');
  handoff('a.1.author', 'journal', null, '2026-11-30T11:01:00.000Z');
  handoff('a.1.reviewer', 'catch-up', null, '2026-11-30T11:31:00.000Z');
  run(w.db, "INSERT INTO rounds (task_id, n, agent, role, verdict, commit_sha, hash, written, seen_at) VALUES ('a.1', 3, 'claude-author', 'author', NULL, 'c', 'h', '2026-11-30T10:44:00.000Z', '2026-11-30T10:44:30.000Z')");
  recordObservedSkill(w.db, 'a.1.author', 1, 'engineering-journal', 'h-skill-1', '2026-11-30T10:05:00.000Z');
  recordObservedSkill(w.db, 'a.1.author', 1, 'pr-guide', 'h-skill-2', '2026-11-30T10:55:00.000Z');
  const mcp = (at: string, id: string, server: string, tool: string, status = 'completed') => line({ timestamp: at, type: 'event_msg',
    payload: { type: 'item_completed', item: { type: 'McpToolCall', id, server, tool, arguments: { q: 'ARGUMENT TEXT' }, status, result: { content: [{ type: 'text', text: 'RESULT TEXT' }] } } } });
  // A session whose hook recorded a skill and whose transcript has not been read: no call, one skill.
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at, template) VALUES ('a.2', 'a', '/r/a', 'b2', '2026-11-30T09:00:00.000Z', 'pair')");
  run(w.db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, adapter_ref, harness_session)
    VALUES ('a.2.author', 'a.2', 'author', 'claude', '/w', 'claude-author', ?, 'running', 'idle', 'ref-a2', 's-2')`, w.dir);
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (4, 'a.2.author', 'confirmed', 'ref-a2', 's-2', '2026-11-30T11:40:00.000Z', '2026-11-30T11:40:00.000Z')");
  recordObservedSkill(w.db, 'a.2.author', 4, 'engineering-journal', 'h-skill-3', '2026-11-30T11:41:00.000Z');
  appendFileSync(w.rollout, [mcp('2026-11-30T10:36:00.000Z', 'call_1', 'skills', 'review-exchange'), mcp('2026-11-30T10:36:30.000Z', 'call_2', 'skills', 'vault_search'),
    mcp('2026-11-30T10:47:00.000Z', 'call_3', 'skills', 'review-exchange', 'failed')].join(''));
}

test('turns: built from launches and handoffs, ended by rounds and submissions; Codex skills from its rollout; coverage by role and phase, and where a skill was skipped', (t) => {
  const w = world(t);
  withTurns(w);
  collectUsage(w.c);
  assert.deepEqual(all<{ skill: string; source: string }>(w.db, "SELECT skill, source FROM skill_uses WHERE participant_id = 'a.1.reviewer'").map((r) => ({ ...r })),
    [{ skill: 'review-exchange', source: 'rollout:call_1' }], 'a skills server\'s skill, not its other tools, nor a failed call');
  // Read again from the start: the same call is not counted twice.
  run(w.db, "UPDATE session_usage SET state = json_remove(state, '$.v')");
  w.setNow('2026-11-30T12:01:02Z');
  collectUsage(w.c);
  assert.equal(one(w.db, "SELECT COUNT(*) AS n FROM skill_uses WHERE participant_id = 'a.1.reviewer'").n, 1);

  const { calls, turns } = usageData(w.db, { client: 'acme' });
  assert.deepEqual(turns.filter((x) => x.calls || x.skills.length).map((x) => [x.id, x.attrs.prompt, x.attrs.phase, x.attrs.round, x.ended, x.skills, x.calls]), [
    ['a.1.author#1', 'launch', 'implementation', 'none', 'submitted c0', ['engineering-journal'], 3],
    ['a.1.reviewer#2', 'first-review', 'review 1', '2', 'round 2', ['review-exchange'], 1],
    ['a.1.author#2', 'findings', 'review 1', '3', 'round 3', ['pr-guide'], 1],
    ['a.1.reviewer#3', 're-review', 'review 2', '4', 'round 4', [], 1],
    ['a.2.author#1', 'launch', 'implementation', 'none', null, ['engineering-journal'], 0],
  ], 'the reviewer\'s launch turn, the journal turn, and the catch-up made no call; a.2\'s author invoked a skill with no call read yet');
  // msg_t (10:50) came after the findings were being delivered (10:39), before they were recovered as sent (10:52).
  const msgT = calls.find((c) => c.key === 'claude:msg_t')!;
  assert.deepEqual([msgT.attrs.turn, msgT.attrs.prompt, msgT.attrs.round, msgT.skills], ['a.1.author#2', 'findings', '3', ['pr-guide']]);

  const cov = usageReport(w.db, { rows: ['role', 'phase'], cols: 'skill', measure: 'coverage', client: 'acme' });
  assert.deepEqual(cov.colKeys, ['engineering-journal', 'pr-guide', 'review-exchange']);
  const at = (...k: string[]) => cov.rows.find((r) => JSON.stringify(r.keys) === JSON.stringify(k))!;
  assert.deepEqual(at('reviewer').cells.map((c) => [c.hits, c.turns]), [[0, 2], [0, 2], [1, 2]]);
  assert.deepEqual(at('author', 'review 1').cells.map((c) => c.coverage), [0, 1, 0]);
  assert.deepEqual(at('author', 'implementation').cells.map((c) => [c.hits, c.turns]), [[2, 2], [0, 2], [0, 2]], 'a.2\'s turn counts, with its skill');
  const text = usageText(cov);
  assert.match(text, /^Skill coverage · everything recorded · workspace acme · by role, then phase · across skill\nOf the turns in each group, the share that invoked the skill/);
  assert.match(text, /\n {2}author +67% \(2\/3\) +33% \(1\/3\) +0% \(0\/3\) +100% \(3\/3\)\n/);
  assert.match(text, /\n {4}review 2 +0% \(0\/1\) +0% \(0\/1\) +0% \(0\/1\) +0% \(0\/1\)\n/);
  assert.match(text, /\nTotal: skill coverage 80% \(4 of 5 turns\)\nBy profile: \S+claude 100% \(2\/2\) · \S+ 100% \(1\/1\) · \S+codex 50% \(1\/2\)\n─+\n/, 'coverage\'s total: turns that invoked any of the skills');
  assert.equal(cov.profiles.reduce((s, x) => s + x.turns, 0), cov.total.turns, 'the profiles\' turns sum to the total');
  assert.match(text, /A total over skills is the share of turns that invoked any of them\./);

  const missing = missingReport(w.db, { where: { role: ['reviewer'] }, client: 'acme' }, 'review-exchange');
  assert.deepEqual(missing.missing.map((x) => x.id), ['a.1.reviewer#3']);
  assert.match(missingText(missing), /^Turns that did not invoke review-exchange · everything recorded · where role=reviewer: 1 of 2\n\n {2}task +role +phase +round +prompt +started +ended +turn\n {2}a\.1 +reviewer +review 2 +4 +re-review +2026-11-30 10:46 +round 4 +a\.1\.reviewer#3$/);

  // Cost by skill: a turn's calls count under each skill invoked in it, and the text says so.
  const bySkill = usageReport(w.db, { rows: ['skill'], client: 'acme' });
  assert.deepEqual(bySkill.rows.map((r) => r.keys[0]), ['review-exchange', 'engineering-journal', 'pr-guide', 'none'], 'by estimated cost; none (the re-review) has no price');
  assert.equal(bySkill.perSkill, true);
  assert.match(usageText(bySkill), /A turn's calls count under each skill invoked in it, so the skills add up to more than the total/);
  assert.throws(() => usageReport(w.db, { rows: ['model'], measure: 'coverage', where: { skill: ['pr-guide'] } }), /coverage counts turns, which have no model/);
});

test('a skill a Codex session read from its file counts in coverage, and the report and the export say it was read', (t) => {
  const w = world(t);
  withTurns(w);
  collectUsage(w.c);
  // As a version before this kept it: the file was read to its end, and the read left out.
  appendFileSync(w.rollout, line({ timestamp: '2026-11-30T10:47:30.000Z', type: 'event_msg', payload: { type: 'item_completed', item: {
    type: 'CommandExecution', id: 'exec-9', command: ['/bin/zsh', '-lc', 'cat /s/review-exchange/SKILL.md'], cwd: 'file:///w', status: 'completed', exit_code: 0, aggregated_output: '---\nname: review-exchange\n---\n# RESULT TEXT\n1\n2\n3\n4\n',
    parsed_cmd: [{ type: 'read', cmd: 'cat /s/review-exchange/SKILL.md', name: 'SKILL.md', path: '/s/review-exchange/SKILL.md' }] } } }));
  run(w.db, "UPDATE session_usage SET offset = ?, state = json_set(state, '$.v', 3) WHERE path = ?", statSync(w.rollout).size, w.rollout);
  w.setNow('2026-11-30T12:01:02Z');
  collectUsage(w.c);
  assert.deepEqual(all<{ how: string; source: string }>(w.db, "SELECT how, source FROM skill_uses WHERE participant_id = 'a.1.reviewer' ORDER BY id").map((r) => ({ ...r })),
    [{ how: 'observed', source: 'rollout:call_1' }, { how: 'read', source: 'rollout:exec-9' }]);
  const q = { where: { role: ['reviewer'], skill: ['review-exchange'] }, client: 'acme', measure: 'coverage' as const };
  const cov = usageReport(w.db, q);
  assert.deepEqual([cov.total.hits, cov.total.read, cov.total.turns], [2, 1, 2]);
  assert.match(usageText(cov), /\nTotal: skill coverage 100% \(2 of 2 turns, 1 by reading the skill's file\)\n/);
  assert.deepEqual(missingReport(w.db, q, 'review-exchange').missing, []);
  const turns = usageExport(w.db, { client: 'acme', where: { role: ['reviewer'] } }, 'turns');
  assert.deepEqual(turns.map((x) => [x['turn'], x['skills'], x['skills_read']]), [['a.1.reviewer#2', 'review-exchange', ''], ['a.1.reviewer#3', 'review-exchange', 'review-exchange']]);
});

test('the report across a column: token class across, filters, each measure; and the export, one row per call and class with every attribute', (t) => {
  const w = world(t);
  withTurns(w);
  collectUsage(w.c);
  const r = usageReport(w.db, { rows: ['role'], cols: 'class', measure: 'tokens', where: { harness: ['codex'] }, client: 'acme' });
  assert.deepEqual(r.colKeys, ['input', 'cache-read', 'output', 'reasoning']);
  assert.deepEqual(r.rows.map((x) => x.keys), [['reviewer']], 'the filter keeps the Codex reviewer');
  assert.deepEqual(r.total.cells.map((c) => c.tokens), [10000, 40000, 700, 300]);
  const text = usageText(r);
  assert.match(text, /^Use in tokens · everything recorded · workspace acme · by role · across class · where harness=codex\n\n/, 'no cost, so no word on estimates');
  // Across a column, the title leads with the measure, and the table keeps its total row, the column totals, set apart by a rule.
  assert.match(text, /\nTotal: 51k tokens · 2 calls · est\. cost ~\$0\.\d+ \(no price for 30k tokens\)\nBy profile: \S+codex 51k \(100%\)\n─+\n/);
  assert.match(text, /\n {12}input +cache-read +output +reasoning +total\n {2}total +10k +40k +700 +300 +51k\n {2}─+\n {2}reviewer +10k +40k +700 +300 +51k/);
  assert.equal(usageReport(w.db, { rows: ['task'], measure: 'calls', client: 'acme' }).total.value, 6);
  near(usageReport(w.db, { rows: ['task'], client: 'acme' }).total.value!, usageReport(w.db, { rows: ['task'], client: 'acme' }).total.cost, 'cost is the default measure');
  assert.deepEqual(usageReport(w.db, { rows: ['task'], top: 1 }).rows.map((x) => x.keys[0]), ['o.1', 'other']);

  const rows = usageExport(w.db, { client: 'acme', where: { task: ['a.1'] } }, 'calls');
  assert.deepEqual(Object.keys(rows[0]!), [...EXPORT_CALL_COLUMNS]);
  const t2 = rows.filter((x) => x['call'] === 'claude:msg_t');
  assert.deepEqual(t2.map((x) => [x['class'], x['tokens'], x['turn'], x['prompt'], x['round'], x['skills'], x['role'], x['phase']]),
    [['input', 7, 'a.1.author#2', 'findings', '3', 'pr-guide', 'author', 'review 2'], ['output', 9, 'a.1.author#2', 'findings', '3', 'pr-guide', 'author', 'review 2']]);
  near(t2[1]!['est_cost_usd'] as number, 9 * 20 / 1e6, 'output\'s estimated cost');
  assert.equal(rows.find((x) => x['model'] === 'gpt-6-astra-mini')!['est_cost_usd'], null, 'no price: no cost');
  assert.equal(usageExport(w.db, { client: 'acme', where: { class: ['reasoning'] } }, 'calls').length, 2, 'a class filter keeps that class\'s rows');
  const csv = toCsv(EXPORT_CALL_COLUMNS, rows);
  assert.equal(csv.split('\n')[0], EXPORT_CALL_COLUMNS.join(','));
  assert.equal(csv.split('\n').length, rows.length + 1);
  assert.doesNotMatch((csv + JSON.stringify(usageExport(w.db, {}, 'turns'))).replaceAll(w.dir, ''), /TEXT/, 'no prompt, argument, or result text');
  const tr = usageExport(w.db, { client: 'acme' }, 'turns');
  assert.deepEqual(Object.keys(tr[0]!), [...EXPORT_TURN_COLUMNS]);
  assert.deepEqual(tr.map((x) => [x['turn'], x['skills'], x['calls']]),
    [['a.1.author#1', 'engineering-journal', 3], ['a.1.reviewer#2', 'review-exchange', 1], ['a.1.author#2', 'pr-guide', 1], ['a.1.reviewer#3', '', 1], ['a.2.author#1', 'engineering-journal', 0]]);
  for (const d of ['model', 'subagent', 'class']) {
    assert.throws(() => usageExport(w.db, { where: { [d]: ['x'] } }, 'turns'), new RegExp(`a turn has no ${d}: leave model, subagent, class out of the filters`));
  }
  assert.equal(toCsv(['a'], [{ a: 'x,"y"' }]), 'a\n"x,""y"""');
});

// ---------------------------------------------------------------- a model with no price

/** The [price] items, as attention lists them for a workspace, or for the developer's unscoped view. */
const priceItemsOf = (w: World, client?: string): AttentionItem[] => attention(w.c, client).filter((i) => i.kind === 'price');

/** One more session of a participant, launched at a time, whose transcript or rollout holds these lines. */
function session(w: World, launch: number, participant: string, profile: string, harness: 'claude' | 'codex', at: string, lines: string): void {
  const id = `more-${launch}`;
  const dir = harness === 'claude' ? join(profile, 'projects', '-w') : join(profile, 'sessions', '2026', '11', '30');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, harness === 'claude' ? `${id}.jsonl` : `rollout-2026-11-30T09-00-00-${id}.jsonl`);
  writeFileSync(path, lines);
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (?, ?, 'confirmed', ?, ?, ?, ?)", launch, participant, `ref-${launch}`, id, at, at);
  if (harness === 'claude') run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES (?, ?, ?, 'claude', 'SessionStart', ?)", `h${launch}`, at, launch, JSON.stringify({ transcript_path: path }));
}

/** Another author on task a.1's workspace, with a profile of its own. */
function participant(w: World, id: string, task: string, harness: string, profile: string): void {
  run(w.db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, state_at, adapter_ref)
    VALUES (?, ?, 'helper', ?, '/w', ?, ?, 'running', 'idle', '2026-11-30T09:00:00.000Z', ?)`, id, task, harness, `${harness}-${id}`, profile, `ref-${id}`);
}

const MINI = [turn('2026-11-30T11:20:00.000Z', 'gpt-6-astra-mini'), count('2026-11-30T11:21:00.000Z', { input_tokens: 900, output_tokens: 10, total_tokens: 910 })].join('');

test('a model with no price raises one [price] item, which names the model, the profile, the command, and where its provider publishes prices; a price clears it', (t) => {
  const w = world(t);
  assert.deepEqual(priceItemsOf(w), [], 'nothing read yet');
  collectUsage(w.c);
  const items = priceItemsOf(w, 'acme');
  assert.deepEqual(items.map((i) => i.key), ['price:gpt-6-astra-mini'], 'the models with a price raise nothing');
  const i = items[0]!;
  assert.equal(i.section, 'wrong');
  assert.match(i.text, /gpt-6-astra-mini has no price/);
  assert.ok(i.text.includes(join(w.dir, 'codex')), `names the profile: ${i.text}`);
  assert.match(i.text, /https:\/\/developers\.openai\.com\/api\/docs\/pricing/);
  assert.match(i.action, /callboard config set price gpt-6-astra-mini input=… output=…/);
  assert.match(i.action, /callboard price dismiss gpt-6-astra-mini/);
  setPrice(w.db, 'gpt-6-astra-mini', { input: 1, output: 4 });
  assert.deepEqual(priceItemsOf(w), [], 'priced');
  unsetPrice(w.db, 'gpt-6-astra-mini');
  assert.deepEqual(priceItemsOf(w).map((x) => x.key), ['price:gpt-6-astra-mini'], 'a gap again once the price is unset');
});

test('one [price] item per model: more calls, a second session, and a second profile, whichever is read first, raise no other and keep its key', (t) => {
  const w = world(t);
  const second = join(w.dir, 'codex-2');
  participant(w, 'a.1.helper', 'a.1', 'codex', second);
  // Launched before the reviewer's session but listed after it, with an earlier call: read later.
  session(w, 11, 'a.1.helper', second, 'codex', '2026-11-30T08:00:00.000Z', MINI.replaceAll('T11:2', 'T08:2'));
  collectUsage(w.c);
  const before = priceItemsOf(w, 'acme');
  assert.deepEqual(before.map((i) => i.key), ['price:gpt-6-astra-mini']);
  assert.doesNotMatch(before[0]!.text, /first used/, 'the profile is one the model was seen on: sessions are not read in the order they ran');
  session(w, 12, 'a.1.reviewer', join(w.dir, 'codex'), 'codex', '2026-11-30T11:15:00.000Z', MINI);
  w.setNow('2026-11-30T12:30:00Z');
  collectUsage(w.c);
  assert.deepEqual(priceItemsOf(w, 'acme'), before, 'the same item, word for word');
  assert.equal(priceItemsOf(w).length, 1);
});

test('[price] items stay with the workspace whose sessions used the model; the unscoped view has one item for all of them', (t) => {
  const w = world(t);
  const other = join(w.dir, 'claude-other');
  session(w, 21, 'o.1.author', other, 'claude', '2026-11-30T09:30:00.000Z', reply('msg_new', '2026-11-30T09:31:00.000Z', 'claude-next-9', { input_tokens: 10, output_tokens: 5 }));
  collectUsage(w.c);
  assert.deepEqual(priceItemsOf(w, 'acme').map((i) => i.key), ['price:gpt-6-astra-mini']);
  const theirs = priceItemsOf(w, 'other');
  assert.deepEqual(theirs.map((i) => i.key), ['price:claude-next-9']);
  assert.match(theirs[0]!.text, /https:\/\/platform\.claude\.com\/docs\/en\/about-claude\/pricing/);
  assert.ok(!theirs[0]!.text.replaceAll(w.dir, '').includes('acme'));
  // Both workspaces on one model.
  const codexOther = join(w.dir, 'codex-other');
  participant(w, 'o.1.helper', 'o.1', 'codex', codexOther);
  session(w, 22, 'o.1.helper', codexOther, 'codex', '2026-11-30T11:15:00.000Z', MINI);
  w.setNow('2026-11-30T12:30:00Z');
  collectUsage(w.c);
  const scoped = priceItemsOf(w, 'other').find((i) => i.key === 'price:gpt-6-astra-mini')!;
  assert.ok(scoped.text.includes(codexOther) && !scoped.text.replaceAll(w.dir, '').includes('acme') && !scoped.text.includes(join(w.dir, 'codex') + ' '), scoped.text);
  const all = priceItemsOf(w).filter((i) => i.key === 'price:gpt-6-astra-mini');
  assert.equal(all.length, 1);
  assert.match(all[0]!.text, /acme[\s\S]*other/);
});

test('a call that names no model, and the fake harness, raise no [price] item', (t) => {
  const w = world(t);
  session(w, 31, 'a.1.author', join(w.dir, 'claude'), 'claude', '2026-11-30T11:15:00.000Z',
    line({ type: 'assistant', timestamp: '2026-11-30T11:16:00.000Z', message: { id: 'msg_none', role: 'assistant', content: [], usage: { input_tokens: 9, output_tokens: 9 } } }));
  run(w.db, "UPDATE participants SET harness = 'fake' WHERE id = 'a.1.reviewer'");
  collectUsage(w.c);
  assert.ok(all(w.db, "SELECT 1 FROM usage_calls WHERE model = 'unknown'").length > 0, 'the call is counted');
  assert.deepEqual(priceItemsOf(w), []);
});

test('a fake session that reports a model first does not hide the real session on it: read as they run, or filled in after an upgrade', (t) => {
  const w = world(t);
  const fake = join(w.dir, 'fake');
  participant(w, 'a.1.fake', 'a.1', 'fake', fake);
  const real = join(w.dir, 'claude');
  const next = (id: string) => reply(id, '2026-11-30T09:31:00.000Z', 'claude-next-9', { input_tokens: 10, output_tokens: 5 });
  session(w, 41, 'a.1.fake', fake, 'claude', '2026-11-30T09:30:00.000Z', next('msg_fake'));
  collectUsage(w.c);
  assert.equal(all(w.db, "SELECT 1 FROM usage_calls WHERE model = 'claude-next-9'").length, 1, 'the fake session\'s call is counted');
  session(w, 42, 'a.1.author', real, 'claude', '2026-11-30T09:40:00.000Z', next('msg_real'));
  w.setNow('2026-11-30T12:30:00Z');
  collectUsage(w.c);
  const check = (what: string) => {
    const items = priceItemsOf(w, 'acme').filter((i) => i.key === 'price:claude-next-9');
    assert.equal(items.length, 1, what);
    assert.ok(items[0]!.text.includes(`on profile ${real}. Anthropic publishes`), `${what}: ${items[0]!.text}`);
  };
  check('read as they run');
  // As an earlier version left it: both calls kept, no models recorded.
  run(w.db, 'DELETE FROM usage_models');
  run(w.db, "DELETE FROM settings WHERE key = 'usage_models_filled'");
  collectUsage(w.c);
  check('filled in after an upgrade');
});

test('models whose calls were kept before Callboard recorded models raise their [price] item after the upgrade', (t) => {
  const w = world(t);
  // As an earlier version left it: a call kept, its session ended long ago and never read again.
  run(w.db, "UPDATE participants SET status = 'ended'");
  run(w.db, "UPDATE launches SET requested_at = '2026-01-01T00:00:00.000Z', harness_session = NULL");
  run(w.db, "INSERT INTO usage_calls (key, launch_id, path, main, at, model, input) VALUES ('old', 2, '/gone.jsonl', 1, '2026-01-01T00:00:00.000Z', 'gpt-old-1', 5)");
  collectUsage(w.c);
  assert.deepEqual(priceItemsOf(w, 'acme').map((i) => i.key), ['price:gpt-old-1']);
});
