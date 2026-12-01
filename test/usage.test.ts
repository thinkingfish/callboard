// What sessions use and roughly cost (src/core/usage.ts, src/usage.ts, and
// the calls src/agents.ts keeps), from fixture transcripts, subagent
// transcripts, and rollouts written into a temp profile. Days and weeks are
// local time, so this file runs in UTC.
process.env['TZ'] = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectUsage, launchUsage } from '../src/agents.ts';
import { useClockSource } from '../src/clock.ts';
import { openDb, type DB } from '../src/db.ts';
import { all, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import {
  claudeTokens, codexTokens, costOf, groupCalls, noTokens, parsePrice, parseWhen, periodOf, phaseAt, phaseTimeline, priceFor, priceTable, usd,
  type Call, type Tokens,
} from '../src/core/usage.ts';
import { prices, setPrice, unsetPrice, usageReport, usageText } from '../src/usage.ts';
import { tempDir } from './helpers.ts';

const T = (iso: string) => Date.parse(iso);
const tok = (t: Partial<Tokens>): Tokens => ({ ...noTokens(), ...t });
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-12, `${what}: ${a} is not ${b}`);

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
  assert.equal(priceFor(table, 'claude-opus-5-5')!.source, 'published list price as of 2026-11-30');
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

test('phases: implementation, a round per submission until the review converges, then the follow-up, which a catch-up does not end', () => {
  const marks = phaseTimeline({
    submissions: [T('2026-11-30T10:10:00Z'), T('2026-11-30T10:45:00Z'), T('2026-11-30T11:30:00Z')],
    reviews: [{ at: T('2026-11-30T10:38:00Z'), verdict: 'findings' }, { at: T('2026-11-30T11:00:00Z'), verdict: 'converged' }, { at: T('2026-11-30T11:35:00Z'), verdict: 'converged' }],
  });
  const at = (iso: string) => phaseAt(marks, T(iso));
  assert.deepEqual(['10:00', '10:10', '10:44', '10:45', '10:59', '11:00', '11:31', '12:00'].map((h) => at(`2026-11-30T${h}:00Z`)),
    ['implementation', 'review 1', 'review 1', 'review 2', 'review 2', 'follow-up', 'follow-up', 'follow-up']);
  // Findings after a convergence reopen the review: the follow-up starts at the convergence after them.
  const reopened = phaseTimeline({
    submissions: [T('2026-11-30T10:10:00Z'), T('2026-11-30T11:10:00Z')],
    reviews: [{ at: T('2026-11-30T10:20:00Z'), verdict: 'converged' }, { at: T('2026-11-30T10:40:00Z'), verdict: 'findings' }, { at: T('2026-11-30T11:20:00Z'), verdict: 'converged' }],
  });
  assert.deepEqual(['10:30', '11:15', '11:25'].map((h) => phaseAt(reopened, T(`2026-11-30T${h}:00Z`))), ['review 1', 'review 2', 'follow-up']);
  assert.deepEqual(phaseTimeline({ submissions: [], reviews: [] }), [{ from: -Infinity, phase: 'implementation' }], 'a solo task is all implementation');
});

test('grouping: subtotals before their subgroups, phases in order, the rest by cost; shares of the whole; days and weeks', () => {
  const call = (task: string, phase: string, model: string, at: string, t: Partial<Tokens>): Call => ({
    at: T(at), tokens: tok(t), task, phase, model, initiative: 'a', client: 'acme', role: 'author', agent: 'x', profile: '~/p', harness: 'claude', template: 'pair', subagent: 'main session',
  });
  const calls = [
    call('a.1', 'review 1', 'claude-opus-5-5', '2026-11-30T10:00:00Z', { output: 1_000_000 }), // $20
    call('a.1', 'implementation', 'claude-opus-5-5', '2026-11-29T10:00:00Z', { input: 1_000_000 }), // $4
    call('a.2', 'implementation', 'claude-opus-5-5', '2026-11-30T10:00:00Z', { output: 2_000_000 }), // $40
    call('a.2', 'implementation', 'fake-model', '2026-11-30T11:00:00Z', { input: 500 }),
  ];
  const table = priceTable({});
  const { rows, total } = groupCalls(calls, ['task', 'phase'], null, table);
  assert.deepEqual(rows.map((r) => r.keys), [['a.2'], ['a.2', 'implementation'], ['a.1'], ['a.1', 'implementation'], ['a.1', 'review 1']]);
  assert.equal(total.cost.usd, 64);
  assert.equal(total.cost.unpriced, 500);
  assert.equal(total.calls, 4);
  near(rows[0]!.share!, 40 / 64, 'a.2\'s share');
  const days = groupCalls(calls, ['task'], 'day', table).rows;
  assert.deepEqual(days.map((r) => r.keys), [['2026-11-29'], ['2026-11-29', 'a.1'], ['2026-11-30'], ['2026-11-30', 'a.2'], ['2026-11-30', 'a.1']]);
  assert.equal(periodOf(T('2026-12-02T10:00:00Z'), 'week'), '2026-11-30', 'a week starts on Monday');
  assert.equal(periodOf(T('2026-11-29T23:00:00Z'), 'week'), '2026-11-23');
  const now = T('2026-11-30T12:00:00Z');
  assert.equal(parseWhen('7d', now), T('2026-11-23T12:00:00Z'));
  assert.equal(parseWhen('2026-11-30', now), T('2026-11-30T00:00:00Z'));
  assert.throws(() => parseWhen('last week', now), /is not a time/);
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
 * Client acme: task a.1 (template pair) with a Claude author, whose session
 * ran a subagent, and a Codex reviewer; three submissions and three reviewer
 * rounds. Client other: task o.1, whose author's transcript has one reply.
 */
function world(t: Parameters<typeof tempDir>[0]): World {
  const dir = tempDir(t);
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
  assert.equal(calls.length, 7, 'msg_a, msg_x, msg_b, msg_t, two Codex counts, and the other client\'s reply; no synthetic message');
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
  assert.doesNotMatch(stored, /TEXT/, 'no prompt, response, or instruction text is kept');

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
  assert.equal(r.total.calls, 6, 'the other client\'s call is not in acme\'s report');
  near(r.rows.reduce((s, x) => s + (x.keys.length === 1 ? x.share ?? 0 : 0), 0), 1, 'the phases\' shares');
  assert.match(cost(['review 1', 'reviewer'])!.classes, /^input 53% · output 26% · cache read 16% · reasoning 5%$/);

  const subs = usageReport(w.db, { by: ['subagent', 'model'], client: 'acme' });
  assert.deepEqual(subs.rows.filter((x) => x.keys.length === 2).map((x) => x.keys),
    [['main session', 'gpt-6-astra'], ['main session', 'claude-opus-5-5'], ['main session', 'gpt-6-astra-mini'], ['code-reviewer', 'claude-haiku-5-5']]);

  // The full view has every client; a client's has only its own.
  assert.deepEqual(usageReport(w.db, { by: ['client'] }).rows.map((x) => x.keys[0]), ['other', 'acme']);
  assert.deepEqual(usageReport(w.db, { by: ['client'], client: 'other' }).rows.map((x) => x.keys[0]), ['other']);
  assert.deepEqual(usageReport(w.db, { by: ['task'], client: 'acme', since: T('2026-11-30T11:00:00Z') }).total.calls, 1, '--since');
  assert.deepEqual(usageReport(w.db, { by: ['task'], client: 'acme', until: T('2026-11-30T10:30:00Z') }).total.calls, 2, '--until, before it');

  const text = usageText(r);
  assert.match(text, /^Use and estimated cost · everything recorded · client acme · by phase, then role\nCosts are estimates from list prices per token class, not a bill/);
  assert.match(text, /\n {2}total +100% +~\$0\.15 +6 +\d+k +input 34% · /);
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
  assert.equal(one(w.db, "SELECT CAST(value AS INTEGER) AS v FROM settings WHERE key = 'usage_backfill_launch'").v, 3);
  // Read once: what is appended later to an old session is not read again.
  appendFileSync(w.transcript, reply('msg_late', '2026-12-20T11:00:00.000Z', 'claude-opus-5-5', { input_tokens: 1 }));
  w.setNow('2026-12-20T12:01:00Z');
  collectUsage(w.c);
  assert.equal(one(w.db, 'SELECT COUNT(*) AS n FROM usage_calls').n, 7);
});
