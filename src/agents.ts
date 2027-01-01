// What each agent session is using, and each profile's quota: the agents
// view of the console (:agents) and `callboard agents`.
//
// Sources, and what is read from them. No prompt or response text is ever
// kept: a line is parsed only for its counts, model, and effort, and a
// failed Codex turn's error, which is the provider's text.
// - Claude Code (and the fake harness, which writes Claude's shape): the
//   session's transcript, which a hook named (transcript_path), under the
//   session's profile. Each assistant message carries its usage; the tokens
//   in context are its input, cache read, and cache creation tokens.
// - Codex: the session's rollout under CODEX_HOME/sessions. Its token_count
//   events carry the cumulative and the latest usage, the model's context
//   window, and the account's rate limits; turn_context carries the model
//   and the reasoning effort. An McpToolCall of a skills server is a skill
//   the session invoked (skill_uses); only the server and tool are read. So
//   is a CommandExecution that read a skill's SKILL.md, kept as read. A
//   task_complete that carries an error is a turn its provider ended (a
//   content restriction, a refused request), for which Codex runs no notify
//   (observed with 0.177.4): it is kept as Callboard's turn-failed event,
//   with the start of the provider's error message, so the session reads as
//   idle on its turn. When the last turn ended is kept too (turnEnd), for one
//   whose notify never came (readUnnotifiedCodex in src/engine.ts).
// - Claude Code's quota: the status line. Claude Code hands the status line
//   command the account's rate limits (five_hour, seven_day: used percent and
//   reset time), the context window's size, and the effort level. Callboard
//   launches each session with its own status line command, `callboard
//   statusline`, which keeps those figures and runs the profile's own status
//   line, if it has one, for the screen. No undocumented endpoint is called
//   and no credentials are read.
//
// Reading: the watcher (each pass, at most every 30 s for a file) reads what
// was appended to each transcript or rollout since it last read it, and keeps
// the counts in session_usage, with the offset it reached. The views read
// that table, so the console and the CLI never read a transcript themselves,
// and a long transcript is read once, as it grows. It reads each Claude
// Code subagent's transcript beside its session's the same way, and keeps
// every model response's tokens by class in usage_calls for callboard usage
// (src/usage.ts). From a session's own file it also keeps the in-harness
// work the session waits on: its background subagents and tasks
// (src/inharness.ts).
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { spawnSync } from './spawn.ts';
import { type DB, logEvent, tx } from './db.ts';
import { nowIso, nowMs } from './clock.ts';
import { callboardHome, inside } from './paths.ts';
import { type Ctx, TURN_FAILED, typedHold } from './engine.ts';
import { turnErrorKind, type TurnErrorKind } from './core/turnerrors.ts';
import { holdCausedBy, releaseCommand } from './delegate.ts';
import { type LaunchRow, type ParticipantRow, type TaskRow, all, one, q, run } from './store.ts';
import { type HarnessName, findCodexRollout } from './adapters/harness.ts';
import { type Background, type Procs, backgroundText, duration, idleBackground, lazyProcs } from './background.ts';
import { type WorkState, claudeWorkLine, codexWorkLine, newWorkState, refreshWork } from './inharness.ts';
import { treeRss } from './resources.ts';
import { ago } from './view.ts';
import { labelOf, recordObservedSkill } from './docs.ts';
import { type AdvisorStanding, advisorLabel, advisorStanding } from './advisor.ts';
import { writerWorkspace } from './writer.ts';
import { type SkillUse, codexSkillUses } from './core/docs.ts';
import { laneDirName } from './core/lanes.ts';
import { fmt, viewOf } from './gate.ts';
import { type Tokens, PRICE_PAGES, UNKNOWN_MODEL, claudeTokens, codexTokens, noTokens, sumTokens, CLASSES } from './core/usage.ts';

// ---------------------------------------------------------------- reading a session's usage

/** Tokens are summed in buckets of this many ms, so a window's share can be added up. */
export const BUCKET_MS = 5 * 60_000;
/** Buckets older than this are dropped: the longest window a provider reports is a week. */
const KEEP_MS = 8 * 24 * 3600_000;
/** The watcher reads a file again at most this often. */
export const USAGE_EVERY_MS = 30_000;

/** One quota window, as a provider reports it. */
export interface QuotaWindow {
  /** Stable within a profile: the provider's window or limit name. */
  key: string;
  /** "5-hour", "weekly", "weekly Opus". */
  label: string;
  usedPct: number;
  /** The window's length; null when the provider does not say. */
  minutes: number | null;
  resetsAt: string | null;
}

/** A provider's rate-limit report, as last seen. */
export interface Limits {
  at: string;
  windows: QuotaWindow[];
}

/**
 * What Callboard keeps from a transcript or rollout: the latest reading
 * (model, effort, context) and Codex's limits. The tokens used are kept per
 * response in usage_calls, where a response in several files counts once.
 */
export interface Usage {
  model: string | null;
  effort: string | null;
  /** Tokens in context at the latest reading. */
  context: number | null;
  /** The context window, when the harness reports it (Codex). */
  window: number | null;
  /** When the latest reading was made. */
  at: string | null;
  /** Codex: the latest rate-limit report for each limit. */
  limits: Record<string, Limits>;
  /** Codex: the cumulative total at the latest token_count. */
  prevTotal: number;
  /** Codex: the cumulative total by class at the latest token_count. */
  prevTokens?: Tokens;
  /** Codex: how many token counts with new tokens the rollout has had, each one call. */
  counts?: number;
  /** The reading's version: a row read by an earlier version is read again from the start. */
  v?: number;
  /** A session's own file: the in-harness work it waits on. Absent from a row read before Callboard kept it, which starts with none. */
  work?: WorkState;
  /** Codex, a session's own file: when its last turn ended other than on an error; null while one runs, and after an error. */
  turnEnd?: string | null;
}

/** 2: the calls are kept too (usage_calls), and subagents' transcripts are read. 3: Codex's skill calls are kept too (skill_uses). 4: so are its reads of a skill's SKILL.md. */
export const USAGE_VERSION = 4;

export function newUsage(): Usage {
  return { model: null, effort: null, context: null, window: null, at: null, limits: {}, prevTotal: 0, counts: 0, v: USAGE_VERSION };
}

/** One model response, as a transcript or rollout line gives it: its own ID when it has one, its model, and its tokens by class. */
export interface CallRecord {
  /** The response's ID (Claude) or which token count of the rollout it is (Codex); null when the line names none. */
  id: string | null;
  at: string | null;
  model: string;
  tokens: Tokens;
  /** False for a subagent's response; Codex's are always the session's. */
  main: boolean;
}

export type OnCall = (c: CallRecord) => void;

const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const str = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);

function bucketOf(at: string | null): string | null {
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? String(Math.floor(ms / BUCKET_MS) * BUCKET_MS) : null;
}

/**
 * One line of a Claude Code transcript. Lines that are not an assistant
 * message's usage are skipped unparsed. onCall gets the response's tokens by
 * class; main is false for a subagent's transcript.
 */
export function claudeLine(u: Usage, line: string, onCall?: OnCall, main = true): void {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const m = d['message'] as Record<string, unknown> | undefined;
  if (d['type'] !== 'assistant' || !m || typeof m['usage'] !== 'object' || !m['usage']) return;
  const us = m['usage'] as Record<string, unknown>;
  const inContext = num(us['input_tokens']) + num(us['cache_read_input_tokens']) + num(us['cache_creation_input_tokens']);
  const at = str(d['timestamp']);
  // The same message is written once per content block, each with its usage so far: usage_calls keeps it once, keyed by its ID.
  const id = str(m['id']) ?? str(d['requestId']) ?? null;
  const model = str(m['model']);
  if (onCall && model !== '<synthetic>') {
    // A sidechain line in a session's own transcript (Claude Code before subagents had files of their own) is a subagent's.
    const own = main && d['isSidechain'] !== true;
    const t = claudeTokens(us, own);
    if (sumTokens(t) > 0) onCall({ id: id && `claude:${id}`, at, model: model ?? UNKNOWN_MODEL, tokens: t, main: own });
  }
  // A subagent's messages use tokens, but not the session's context.
  if (d['isSidechain'] === true) return;
  if (model && model !== '<synthetic>') u.model = model;
  const effort = str(d['effort']);
  if (effort) u.effort = effort;
  if (inContext > 0) {
    u.context = inContext;
    u.at = at ?? u.at;
  }
}

/** A window's length as the developer reads it. */
export function windowLabel(minutes: number | null): string {
  if (minutes === null) return 'window';
  if (minutes === 10080) return 'weekly';
  if (minutes === 1440) return 'daily';
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

const epochIso = (s: unknown): string | null => (typeof s === 'number' && Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null);

/** Codex's rate_limits: its primary and secondary windows, labelled by length; a limit other than codex's own is model-specific. */
export function codexLimits(rl: Record<string, unknown>, at: string): { id: string; limits: Limits } | null {
  const id = str(rl['limit_id']) ?? 'codex';
  const name = id === 'codex' ? null : str(rl['limit_name']) ?? id;
  const windows: QuotaWindow[] = [];
  for (const which of ['primary', 'secondary'] as const) {
    const w = rl[which] as Record<string, unknown> | null | undefined;
    if (!w || typeof w !== 'object') continue;
    const minutes = typeof w['window_minutes'] === 'number' ? w['window_minutes'] : null;
    windows.push({
      key: `${id}:${which}`, label: `${name ? `${name} ` : ''}${windowLabel(minutes)}`,
      usedPct: num(w['used_percent']), minutes, resetsAt: epochIso(w['resets_at']),
    });
  }
  return windows.length ? { id, limits: { at, windows } } : null;
}

/** One line of a Codex rollout. Only turn_context and token_count lines are parsed. onCall gets each count's new tokens by class. */
export function codexLine(u: Usage, line: string, onCall?: OnCall): void {
  const turn = line.includes('"turn_context"');
  if (!turn && !line.includes('"token_count"')) return;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const p = d['payload'] as Record<string, unknown> | undefined;
  if (!p) return;
  const at = str(d['timestamp']);
  if (d['type'] === 'turn_context') {
    u.model = str(p['model']) ?? u.model;
    const mode = (p['collaboration_mode'] as { settings?: Record<string, unknown> } | undefined)?.settings;
    u.effort = str(p['effort']) ?? str(mode?.['reasoning_effort']) ?? u.effort;
    return;
  }
  if (d['type'] !== 'event_msg' || p['type'] !== 'token_count') return;
  const info = p['info'] as Record<string, unknown> | null | undefined;
  if (info) {
    const cumulative = (info['total_token_usage'] ?? {}) as Record<string, unknown>;
    const total = num(cumulative['total_tokens']);
    // A total below the last one is a new count (a resumed thread): all of it is new.
    const reset = total < u.prevTotal;
    const added = reset ? total : total - u.prevTotal;
    u.prevTotal = total;
    const classes = codexTokens(cumulative);
    if (added > 0) {
      const prev = reset ? noTokens() : u.prevTokens ?? noTokens();
      let t = noTokens();
      for (const k of CLASSES) t[k] = classes[k] - prev[k];
      // Classes that do not add up to the new total (a count that names only total_tokens) leave it all as input.
      if (CLASSES.some((k) => t[k] < 0) || sumTokens(t) !== added) t = { ...noTokens(), input: added };
      // Each count with new tokens is one call, named by its place in the rollout: the same on every read, and
      // distinct after a reset, however the totals repeat. A repeated count (a rate-limit update) adds nothing.
      u.counts = (u.counts ?? 0) + 1;
      onCall?.({ id: `codex:${u.counts}`, at, model: u.model ?? UNKNOWN_MODEL, tokens: t, main: true });
    }
    u.prevTokens = classes;
    const last = info['last_token_usage'] as Record<string, unknown> | undefined;
    if (last) u.context = num(last['total_tokens']);
    if (typeof info['model_context_window'] === 'number') u.window = info['model_context_window'];
    u.at = at ?? u.at;
  }
  const rl = p['rate_limits'] as Record<string, unknown> | null | undefined;
  if (rl && typeof rl === 'object' && at) {
    const got = codexLimits(rl, at);
    if (got) u.limits[got.id] = got.limits;
  }
}

/** A Codex turn its provider ended with an error: its rollout's task_complete names the turn and the error. */
export interface FailedTurn {
  turn: string;
  at: string;
  error: string;
  of: TurnErrorKind;
}

/** The provider's own words, on one line and short: they say why the turn ended. */
function shortError(message: string): string {
  const flat = message.replace(/\s+/g, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
}

/**
 * The turn a line of Claude Code's transcript says ended on an error, or null
 * (2.1.358): an assistant line it wrote itself, with isApiErrorMessage and
 * the error's class. Only a server_error and a rate_limit, the usage limits:
 * it goes on by itself after some of the others, such as max_output_tokens.
 */
export function claudeFailedTurn(line: string): FailedTurn | null {
  if (!line.includes('"isApiErrorMessage"')) return null;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const of = d['error'] === 'server_error' ? 'connection' : d['error'] === 'rate_limit' ? 'limit' : null;
  if (d['type'] !== 'assistant' || d['isApiErrorMessage'] !== true || d['isSidechain'] === true || !of) return null;
  const content = (d['message'] as Record<string, unknown> | undefined)?.['content'];
  const text = Array.isArray(content) ? content.map((x) => str((x as Record<string, unknown>)?.['text']) ?? '').join(' ') : str(content) ?? '';
  const turn = str(d['uuid']);
  const at = str(d['timestamp']);
  return text.trim() && turn && at ? { turn, at, error: shortError(text), of } : null;
}

/** The turn a rollout line says failed, or null. Only a task_complete line with an error is parsed. */
export function codexFailedTurn(line: string): FailedTurn | null {
  if (!line.includes('"task_complete"') || !line.includes('"error"')) return null;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const p = d['payload'] as Record<string, unknown> | undefined;
  if (d['type'] !== 'event_msg' || p?.['type'] !== 'task_complete') return null;
  const e = p['error'];
  const message = e && typeof e === 'object' ? str((e as Record<string, unknown>)['message']) : str(e);
  const turn = str(p['turn_id']);
  const at = str(d['timestamp']);
  if (!message || !turn || !at) return null;
  return { turn, at, error: shortError(message), of: turnErrorKind(message) };
}

/** Notes what a rollout line says of whether the session's turn is over (Usage.turnEnd). */
function codexTurnEnd(u: Usage, line: string): void {
  if (!/"type":"(task_started|task_complete|turn_aborted)"/.test(line)) return;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const p = d['payload'] as Record<string, unknown> | undefined;
  if (d['type'] !== 'event_msg' || !p) return;
  if (p['type'] === 'task_started') u.turnEnd = null;
  // One that ended on an error is kept as turn-failed.
  else if (p['type'] === 'turn_aborted' || p['type'] === 'task_complete') u.turnEnd = p['error'] ? null : str(d['timestamp']);
}

/**
 * Reads the complete lines appended to a file since `offset`, a chunk at a
 * time, and returns the offset after the last complete line. A line still
 * being written is left for the next read.
 */
export function readAppended(path: string, offset: number, onLine: (line: string) => void, chunk = 1 << 20): number {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(chunk);
    let carry: Buffer = Buffer.alloc(0);
    let pos = offset;
    for (;;) {
      const n = readSync(fd, buf, 0, chunk, pos);
      if (n <= 0) break;
      pos += n;
      // A copy: buf is read into again.
      const data = Buffer.concat([carry, buf.subarray(0, n)]);
      const end = data.lastIndexOf(0x0a);
      if (end < 0) {
        carry = data;
        continue;
      }
      for (const line of data.subarray(0, end).toString('utf8').split('\n')) if (line) onLine(line);
      carry = data.subarray(end + 1);
    }
    return pos - carry.length;
  } finally {
    closeSync(fd);
  }
}

interface UsageRow {
  launch_id: number;
  path: string;
  ino: number;
  offset: number;
  state: string;
  read_at: string;
}

/** A file a launch's usage is read from: main is false for a Claude Code subagent's transcript. */
export interface SessionFile {
  path: string;
  main: boolean;
}

/**
 * The subagents' transcripts beside a Claude Code transcript: Claude Code
 * 2.1.332 writes a subagent's to <dir>/<session id>/subagents/agent-<id>.jsonl,
 * next to agent-<id>.meta.json, which names its type and description.
 */
export function subagentFiles(transcript: string): string[] {
  if (!transcript.endsWith('.jsonl')) return [];
  const dir = join(transcript.slice(0, -'.jsonl'.length), 'subagents');
  try {
    return readdirSync(dir).filter((n) => n.startsWith('agent-') && n.endsWith('.jsonl')).sort().map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/**
 * The files a launch's usage is read from: its transcripts and their
 * subagents' (Claude, fake) or its rollout (Codex), each inside its profile
 * as the filesystem resolves it, so a link out of the profile is not read.
 * None for agy, whose transcript is in a format of its own that Callboard
 * does not read yet.
 */
export function sessionFiles(db: DB, l: LaunchRow, p: ParticipantRow): SessionFile[] {
  if (p.harness === 'agy') return [];
  // Its logs were deleted (src/sessionlogs.ts): its usage is as it was read before.
  if (one(db, COLLECTED, l.id)) return [];
  const profile = resolve(p.profile);
  const under = (f: string) => f.endsWith('.jsonl') && inside(f, profile);
  if (p.harness === 'codex') {
    const known = one<{ path: string }>(db, 'SELECT path FROM session_usage WHERE launch_id = ?', l.id);
    if (known) return under(known.path) ? [{ path: known.path, main: true }] : [];
    const found = l.harness_session ? findCodexRollout(profile, l.harness_session) : null;
    return found && under(found) ? [{ path: found, main: true }] : [];
  }
  // A hook names the transcript; /clear starts another, so every one the launch reported counts.
  const paths = all<{ path: string | null }>(db,
    "SELECT DISTINCT json_extract(payload, '$.transcript_path') AS path FROM hook_events WHERE launch_id = ? AND json_extract(payload, '$.transcript_path') IS NOT NULL", l.id);
  return paths.map((x) => x.path!).filter(under).flatMap((path) => [
    { path, main: true },
    ...subagentFiles(path).filter(under).map((s) => ({ path: s, main: false })),
  ]);
}

/** A launch whose logs Callboard deleted once its task had closed (src/sessionlogs.ts). An attempt that stopped part way is not one. */
const COLLECTED = 'SELECT 1 FROM session_logs WHERE launch_id = ? AND collected_at IS NOT NULL';
const NOT_COLLECTED = 'NOT EXISTS (SELECT 1 FROM session_logs s WHERE s.launch_id = l.id AND s.collected_at IS NOT NULL)';

/** Launches read by the backfill in one pass: those older than a week, read once after an upgrade. */
const BACKFILL_PER_PASS = 5;
/** Per version: after an upgrade that reads more, every older launch is read once again. */
const BACKFILL_SETTING = `usage_backfill_launch_v${USAGE_VERSION}`;

/** Set once usage_models holds the models of the calls kept before it existed. */
const MODELS_SETTING = 'usage_models_filled';

/** Once, after an upgrade: the models of every call kept so far, so one whose sessions have ended is checked for a price too. */
function fillModels(db: DB): void {
  if (one(db, 'SELECT 1 FROM settings WHERE key = ?', MODELS_SETTING)) return;
  const priced = Object.keys(PRICE_PAGES);
  tx(db, () => {
    const at = nowIso();
    run(db, `INSERT OR IGNORE INTO usage_models (client, model, profile, harness, seen_at)
      SELECT i.client, c.model, p.profile, p.harness, ? FROM usage_calls c JOIN launches l ON l.id = c.launch_id
        JOIN participants p ON p.id = l.participant_id JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
      WHERE p.harness IN (${priced.map(() => '?').join(', ')}) GROUP BY i.client, c.model`, at, ...priced);
    run(db, 'INSERT INTO settings (key, value) VALUES (?, ?)', MODELS_SETTING, at);
  });
}

/**
 * The watcher's step: reads what was appended to each recent launch's files
 * since the last read, at most every USAGE_EVERY_MS for a file, and keeps the
 * counts and the calls. A launch is read while its session runs, and for a
 * week after it started, so a window's share still counts it. An older
 * launch is read once, a few a pass, so a report covers the calls made
 * before Callboard kept them.
 */
export function collectUsage(c: Ctx): void {
  fillModels(c.db);
  const since = new Date(nowMs() - KEEP_MS).toISOString();
  const launches = all<LaunchRow>(c.db,
    `SELECT l.* FROM launches l JOIN participants p ON p.id = l.participant_id
     WHERE l.harness_session IS NOT NULL AND (l.requested_at >= ? OR p.status = 'running') AND ${NOT_COLLECTED} ORDER BY l.id`, since);
  const done = Number(one<{ value: string }>(c.db, 'SELECT value FROM settings WHERE key = ?', BACKFILL_SETTING)?.value ?? 0);
  const older = all<LaunchRow>(c.db,
    `SELECT l.* FROM launches l JOIN participants p ON p.id = l.participant_id
     WHERE l.harness_session IS NOT NULL AND l.id > ? AND l.requested_at < ? AND p.status <> 'running' AND ${NOT_COLLECTED} ORDER BY l.id LIMIT ?`, done, since, BACKFILL_PER_PASS);
  for (const l of [...launches, ...older]) {
    const p = q.participant(c.db, l.participant_id);
    if (!p || p.status === 'external') continue;
    for (const f of sessionFiles(c.db, l, p)) {
      try {
        readOne(c.db, l, p, f);
      } catch (e) {
        logEvent(c.db, 'error', `reading ${f.path} for usage: ${(e as Error).message}`, { task: p.task_id, participant: p.id });
      }
    }
  }
  if (older.length) run(c.db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', BACKFILL_SETTING, String(older.at(-1)!.id));
}

/** A subagent's type and description, from the meta file beside its transcript; nothing else is read from it. */
function subagentMeta(path: string, file: string | null = `${path.slice(0, -'.jsonl'.length)}.meta.json`): { type: string | null; description: string | null } {
  if (file === null) return { type: null, description: null };
  try {
    const m = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    return { type: str(m['agentType']), description: str(m['description']) };
  } catch {
    return { type: null, description: null };
  }
}

/** Keeps a call: each count is the largest seen, and it belongs to the file with its earliest line, a main session's on a tie. */
const UPSERT_CALL = `INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, cache_read, cache_write, cache_write_1h, output, reasoning)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (key) DO UPDATE SET
    input = MAX(input, excluded.input), cache_read = MAX(cache_read, excluded.cache_read), cache_write = MAX(cache_write, excluded.cache_write),
    cache_write_1h = MAX(cache_write_1h, excluded.cache_write_1h), output = MAX(output, excluded.output), reasoning = MAX(reasoning, excluded.reasoning),
    launch_id = CASE WHEN excluded.at < at OR (excluded.at = at AND excluded.main > main) THEN excluded.launch_id ELSE launch_id END,
    path = CASE WHEN excluded.at < at OR (excluded.at = at AND excluded.main > main) THEN excluded.path ELSE path END,
    model = CASE WHEN excluded.at < at OR (excluded.at = at AND excluded.main > main) THEN excluded.model ELSE model END,
    main = CASE WHEN excluded.at < at OR (excluded.at = at AND excluded.main > main) THEN excluded.main ELSE main END,
    at = MIN(at, excluded.at)`;

export interface ReadOpts {
  /** Read now, however recently the file was read (USAGE_EVERY_MS). */
  now?: boolean;
  /** Read from the start, the kept cursor discarded, as after an upgrade. */
  fromStart?: boolean;
  /**
   * A subagent's meta file, as the caller verified it; null reads none.
   * Unset, the file beside the transcript, as the watcher reads it.
   */
  meta?: string | null;
}

/**
 * Reads what a file of a launch holds past its cursor and keeps it. Returns
 * the offset the read reached, or null when it did not read: too soon
 * after the last read, or the file is not there.
 */
export function readOne(db: DB, l: LaunchRow, p: ParticipantRow, f: SessionFile, o: ReadOpts = {}): number | null {
  const { path, main } = f;
  const row = one<UsageRow>(db, 'SELECT * FROM session_usage WHERE launch_id = ? AND path = ?', l.id, path);
  if (!o.now && row && nowMs() - Date.parse(row.read_at) < USAGE_EVERY_MS) return null;
  let st;
  try {
    st = statSync(path);
  } catch {
    return null; // not written yet, or removed
  }
  const kept = row ? (JSON.parse(row.state) as Usage) : null;
  // A replaced or truncated file, or one read by an earlier version, is read again from the start.
  const fresh = !!o.fromStart || !row || !kept || kept.v !== USAGE_VERSION || row.ino !== st.ino || st.size < row.offset;
  const u: Usage = fresh ? newUsage() : kept;
  const from = fresh ? 0 : row.offset;
  const calls: CallRecord[] = [];
  const onCall = (x: CallRecord) => calls.push(x);
  // Codex's skills are MCP calls, and reads of a SKILL.md, in the same rollout (Claude's reach Callboard through a hook).
  const skills: SkillUse[] = [];
  const failed: FailedTurn[] = [];
  // The session's own file says what in-harness work it waits on; a subagent's file does not.
  const work = main ? (u.work ??= newWorkState()) : null;
  const line = p.harness === 'codex'
    ? (s: string) => {
      codexLine(u, s, onCall);
      skills.push(...codexSkillUses(s));
      if (work) codexWorkLine(work, s);
      if (main) codexTurnEnd(u, s);
      const f = main ? codexFailedTurn(s) : null;
      if (f) failed.push(f);
    }
    : (s: string) => {
      claudeLine(u, s, onCall, main);
      if (work) claudeWorkLine(work, s);
      const f = main ? claudeFailedTurn(s) : null;
      if (f) failed.push(f);
    };
  const offset = st.size > from ? readAppended(path, from, line) : from;
  if (work) refreshWork(work, p.harness, p.profile, path, readAppended);
  tx(db, () => {
    const at = nowIso();
    for (const x of calls) {
      // A line with no ID of its own counts once per file and time.
      const key = x.id ? (p.harness === 'codex' ? `${x.id}@${path}` : x.id) : `line:${path}@${x.at ?? ''}`;
      const t = x.tokens;
      run(db, UPSERT_CALL, key, l.id, path, x.main ? 1 : 0, x.at ?? at, x.model, t.input, t.cacheRead, t.cacheWrite, t.cacheWrite1h, t.output, t.reasoning);
    }
    // Only a harness whose provider publishes prices: a fake session must not take a model's one row from a real one.
    for (const model of PRICE_PAGES[p.harness] ? new Set(calls.map((x) => x.model)) : []) {
      run(db, `INSERT OR IGNORE INTO usage_models (client, model, profile, harness, seen_at)
        SELECT i.client, ?, ?, ?, ? FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?`, model, p.profile, p.harness, at, p.task_id);
    }
    for (const x of skills) recordObservedSkill(db, p.id, l.id, x.skill, x.source, x.at ?? at, x.how);
    // Once per turn: a file read again from the start finds the same ones.
    for (const f of failed) {
      run(db, "INSERT OR IGNORE INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'callboard', ?, ?, ?)",
        `${TURN_FAILED}-L${l.id}-${f.turn}`, f.at, l.id, p.id, TURN_FAILED, l.harness_session, JSON.stringify({ turn: f.turn, error: f.error, of: f.of }));
    }
    // Read until it names a type: the meta file may follow the transcript's first line.
    if (!main && !one(db, 'SELECT 1 FROM usage_subagents WHERE path = ? AND agent_type IS NOT NULL', path)) {
      const m = subagentMeta(path, o.meta === undefined ? undefined : o.meta);
      run(db, 'INSERT OR REPLACE INTO usage_subagents (path, launch_id, agent_type, description) VALUES (?, ?, ?, ?)', path, l.id, m.type, m.description);
    }
    run(db, `INSERT INTO session_usage (launch_id, path, ino, offset, state, read_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (launch_id, path) DO UPDATE SET ino = excluded.ino, offset = excluded.offset, state = excluded.state, read_at = excluded.read_at`,
    l.id, path, st.ino, offset, JSON.stringify(u), at);
  });
  return offset;
}

/** A launch's usage: its latest reading, and the tokens its calls used. */
export interface LaunchUsage extends Usage {
  /** Tokens used so far, every class, over every call the launch made (its subagents' too), each counted once. */
  total: number;
  /** total, by BUCKET_MS bucket (its start, in epoch ms), for the last week and a day. */
  buckets: Record<string, number>;
}

/**
 * A launch's usage over all its files: the latest reading (a subagent's file
 * makes none), and the tokens from usage_calls, so the agents view, the
 * quota panes, and callboard usage count each response once and alike.
 */
export function launchUsage(db: DB, launchId: number): LaunchUsage | null {
  const rows = all<UsageRow>(db, 'SELECT * FROM session_usage WHERE launch_id = ?', launchId);
  if (!rows.length) return null;
  const us = rows.map((r) => JSON.parse(r.state) as Usage).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const out: LaunchUsage = { ...us.at(-1)!, total: 0, buckets: {} };
  const cut = nowMs() - KEEP_MS;
  for (const c of all<{ at: string; n: number }>(db,
    'SELECT at, input + cache_read + cache_write + cache_write_1h + output + reasoning AS n FROM usage_calls WHERE launch_id = ?', launchId)) {
    out.total += c.n;
    const b = bucketOf(c.at);
    if (b !== null && Number(b) + BUCKET_MS > cut) out.buckets[b] = (out.buckets[b] ?? 0) + c.n;
  }
  return out;
}

// ---------------------------------------------------------------- the status line (Claude Code)

/** What Callboard keeps from what Claude Code hands its status line: no text, only figures. */
export interface StatusRecord {
  at: string;
  sessionId: string | null;
  model: string | null;
  effort: string | null;
  window: number | null;
  context: number | null;
  limits: Limits | null;
}

export function statusDir(home = callboardHome()): string {
  return join(home, 'status');
}

export function statusPath(launchId: number | string, home = callboardHome()): string {
  return join(statusDir(home), `L${launchId}.json`);
}

const CLAUDE_WINDOWS: Record<string, { label: string; minutes: number | null }> = {
  five_hour: { label: '5-hour', minutes: 300 },
  seven_day: { label: 'weekly', minutes: 10080 },
  seven_day_opus: { label: 'weekly Opus', minutes: 10080 },
  seven_day_sonnet: { label: 'weekly Sonnet', minutes: 10080 },
};

/** The figures in Claude Code's status line input (its documented JSON). */
export function statusRecord(input: Record<string, unknown>, at: string): StatusRecord {
  const cw = (input['context_window'] ?? {}) as Record<string, unknown>;
  const rl = input['rate_limits'] as Record<string, unknown> | null | undefined;
  const windows: QuotaWindow[] = [];
  for (const [key, w] of Object.entries(rl && typeof rl === 'object' ? rl : {})) {
    if (!w || typeof w !== 'object') continue;
    const x = w as Record<string, unknown>;
    if (typeof x['used_percentage'] !== 'number') continue;
    const period = str(x['period']);
    const known = CLAUDE_WINDOWS[key] ?? (key === 'spend_limit'
      ? { label: `${period ?? ''} spend limit`.trim(), minutes: period === 'daily' ? 1440 : period === 'weekly' ? 10080 : null }
      : { label: key.replaceAll('_', ' '), minutes: null });
    windows.push({ key, label: known.label, usedPct: x['used_percentage'], minutes: known.minutes, resetsAt: epochIso(x['resets_at']) });
  }
  const model = (input['model'] ?? {}) as Record<string, unknown>;
  const effort = (input['effort'] ?? {}) as Record<string, unknown>;
  return {
    at,
    sessionId: str(input['session_id']),
    model: str(model['id']),
    effort: str(effort['level']),
    window: typeof cw['context_window_size'] === 'number' ? cw['context_window_size'] : null,
    context: typeof cw['total_input_tokens'] === 'number' ? cw['total_input_tokens'] : null,
    limits: windows.length ? { at, windows } : null,
  };
}

/** The status line command a session's profile sets for itself, if any. */
export function ownStatusLine(profile: string): string | null {
  try {
    const s = JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')) as { statusLine?: { type?: string; command?: string } };
    return s.statusLine?.type === 'command' && s.statusLine.command ? s.statusLine.command : null;
  } catch {
    return null;
  }
}

/**
 * callboard statusline: keeps the figures for this launch, then runs the
 * profile's own status line with the same input and prints what it prints,
 * so the developer's status line still shows. Never fails the harness.
 */
export function statuslineCommand(launch: string | null, stdin: string): string {
  let input: Record<string, unknown> = {};
  try {
    input = JSON.parse(stdin || '{}') as Record<string, unknown>;
  } catch {
    /* nothing to keep */
  }
  try {
    if (launch && /^\d+$/.test(launch)) {
      const dir = statusDir();
      const path = statusPath(launch);
      const first = !existsSync(path);
      mkdirSync(dir, { recursive: true });
      const tmp = `${path}.${process.pid}`;
      writeFileSync(tmp, JSON.stringify(statusRecord(input, nowIso())));
      renameSync(tmp, path);
      // A launch's first record clears out those of launches more than a week and a day old.
      if (first) {
        for (const n of readdirSync(dir)) {
          const f = join(dir, n);
          try {
            if (nowMs() - statSync(f).mtimeMs > KEEP_MS) rmSync(f, { force: true });
          } catch {
            /* gone already */
          }
        }
      }
    }
  } catch {
    /* the status line still shows */
  }
  const profile = process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude');
  const own = ownStatusLine(profile);
  if (!own || /\bcallboard\b\S*\s+statusline\b/.test(own)) return '';
  const r = spawnSync('sh', ['-c', own], { input: stdin, encoding: 'utf8', timeout: 5000 });
  return r.stdout ?? '';
}

/**
 * A launch's status-line figures. A session in a lane writes them in its
 * workspace's directory under status/, which is bound where status/ is inside
 * the lane, so that directory is read too: only the launch's own workspace's,
 * since a session in one lane can write any name in its own directory.
 */
export function readStatus(db: DB, launchId: number): StatusRecord | null {
  const client = one<{ client: string }>(db,
    `SELECT i.client FROM launches l JOIN participants p ON p.id = l.participant_id JOIN tasks t ON t.id = p.task_id
     JOIN initiatives i ON i.id = t.initiative_id WHERE l.id = ?`, launchId)?.client;
  const paths = [statusPath(launchId), ...(client === undefined ? [] : [join(statusDir(), laneDirName(client), `L${launchId}.json`)])];
  for (const path of paths) {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as StatusRecord;
    } catch {
      /* not here */
    }
  }
  return null;
}

// ---------------------------------------------------------------- profile settings

/** The model and effort a profile's own settings name, read from settings.json (Claude) or config.toml (Codex); none for agy, whose settings Callboard does not read. */
export function profileDefaults(harness: string, profile: string): { model: string | null; effort: string | null } {
  if (harness === 'agy') return { model: null, effort: null };
  if (harness === 'codex') {
    let text = '';
    try {
      text = readFileSync(join(profile, 'config.toml'), 'utf8');
    } catch {
      return { model: null, effort: null };
    }
    // Top-level keys only: those before the first table.
    const top = text.split(/^\s*\[/m)[0] ?? '';
    const key = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*"([^"]*)"`, 'm').exec(top)?.[1] ?? null;
    return { model: key('model'), effort: key('model_reasoning_effort') };
  }
  try {
    const s = JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')) as { model?: unknown; effortLevel?: unknown };
    return { model: str(s.model), effort: str(s.effortLevel) };
  } catch {
    return { model: null, effort: null };
  }
}

/**
 * Claude's context window when the status line has not reported it: 1M for
 * a [1m] model or a context already past 200k, 200k otherwise.
 */
export function assumedWindow(model: string, used: number | null = null): number {
  return /\[1m\]/i.test(model) || (used ?? 0) > 200_000 ? 1_000_000 : 200_000;
}

/** A profile directory as the developer writes it: ~/.claude. */
export function profileName(p: string): string {
  const home = homedir();
  return p === home ? '~' : p.startsWith(home + sep) ? `~${p.slice(home.length)}` : p;
}

/** "12.3k", "1.2M": a token count. */
export function tokens(n: number | null): string {
  if (n === null) return '—';
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1).replace(/\.?0+$/, '')}M`;
}

// ---------------------------------------------------------------- the sessions

export type AgentState = 'working' | 'idle' | 'background' | 'permission' | 'dialog' | 'typed' | 'starting' | 'exited' | 'failed' | 'unknown';
export const AGENT_STATES: AgentState[] = ['working', 'idle', 'background', 'permission', 'dialog', 'typed', 'starting', 'exited', 'failed', 'unknown'];

export interface AgentRow {
  /** Participant ID. */
  id: string;
  task: string;
  role: string;
  /** The role as the developer sees it (editor for a docs task's reviewer). */
  label: string;
  agent: string;
  client: string;
  harness: string;
  model: string;
  effort: string;
  /** The profile directory, as ~/.claude. */
  profile: string;
  state: AgentState;
  /** The state in words: "running/idle · waiting on background work: npm run check, 3m 10s". */
  stateText: string;
  /** When it entered that state. */
  since: string | null;
  sinceAgo: string;
  background: Background | null;
  context: { used: number | null; window: number | null; assumed: boolean; pct: number | null };
  /** Tokens used so far in the session. */
  used: number | null;
  launchedAt: string | null;
  launchedAgo: string;
  lastAt: string | null;
  lastAgo: string;
  rss: number | null;
  /** Ended, exited, or failed: listed only on request. */
  done: boolean;
  attach: string | null;
  /**
   * A session that serves no ordinary task, for the pane a click on its row
   * opens: an advisor (serving or on standby) or the memory-maker, as
   * advisor status tells it, or the workspace's writer. Null for any other.
   */
  standing: AdvisorStanding | { kind: 'writer'; client: string } | null;
  /** Its latest launch's logs, deleted once its task had closed (src/sessionlogs.ts); null while they are kept. */
  logs: { collectedAt: string; bytes: number } | null;
  /** When they were deleted, in words: "3d ago". */
  logsAgo: string;
}

export type AgentSort = 'task' | 'state' | 'profile' | 'context' | 'age';
export const AGENT_SORTS: AgentSort[] = ['task', 'state', 'profile', 'context', 'age'];

export interface AgentFilter {
  /** Only this workspace's sessions and profiles. */
  client?: string | null;
  /** Ended, exited, and failed sessions too. */
  all?: boolean;
  task?: string;
  state?: string;
  profile?: string;
  sort?: AgentSort;
}

/** Which state a session is in, as the agents view names it. */
function stateOf(db: DB, p: ParticipantRow, bg: Background | null): { state: AgentState; text: string; since: string | null } {
  if (p.status === 'failed') return { state: 'failed', text: 'failed', since: p.state_at };
  if (p.status === 'ended' || p.status === 'offline' || p.state === 'exited') return { state: 'exited', text: 'exited', since: p.state_at };
  if (p.status !== 'running') return { state: 'starting', text: `starting (${p.status})`, since: q.latestLaunch(db, p.id)?.requested_at ?? null };
  const held = typedHold(db, p);
  const by = held ? holdCausedBy(db, p) : null;
  if (held) return { state: 'typed', text: `typed into${by ? ` by ${by}: theirs until they release it` : ': yours until you release it'} (${releaseCommand(db, p)})`, since: p.hold_since ?? held.at };
  if (p.state === 'working') return { state: 'working', text: 'running/working', since: p.state_at };
  if (p.state === 'idle') return bg ? { state: 'background', text: `running/idle · ${backgroundText(bg)}`, since: p.state_at } : { state: 'idle', text: 'running/idle', since: p.state_at };
  if (p.state === 'permission') return { state: 'permission', text: 'waiting for permission', since: p.state_at };
  if (p.state === 'dialog') return { state: 'dialog', text: 'waiting at a dialog', since: p.state_at };
  return { state: 'unknown', text: 'running', since: p.state_at };
}

/** Every session Callboard launched, in view, as rows: unfiltered and unsorted. */
export function agentRows(c: Ctx, client?: string | null, procs: () => Procs = lazyProcs(c)): AgentRow[] {
  const parts = all<ParticipantRow & { client: string }>(c.db,
    `SELECT p.*, i.client FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE p.adapter_ref IS NOT NULL AND p.status NOT IN ('planned', 'external') ORDER BY p.task_id, p.role`)
    .filter((r) => client == null || r.client === client);
  const defaults = new Map<string, { model: string | null; effort: string | null }>();
  const defaultsOf = (h: string, prof: string) => {
    const k = `${h}\0${prof}`;
    if (!defaults.has(k)) defaults.set(k, profileDefaults(h, prof));
    return defaults.get(k)!;
  };
  return parts.map(({ client: cl, ...p }) => {
    const task = q.task(c.db, p.task_id) as TaskRow;
    const launch = q.latestLaunch(c.db, p.id);
    const usage = launch ? launchUsage(c.db, launch.id) : null;
    const status = launch && (p.harness === 'claude' || p.harness === 'fake') ? readStatus(c.db, launch.id) : null;
    const bg = idleBackground(procs, p);
    const st = stateOf(c.db, p, bg);
    const done = st.state === 'exited' || st.state === 'failed';
    const prof = defaultsOf(p.harness, p.profile);
    const model = usage?.model ?? status?.model ?? (p.model || prof.model || 'default');
    const effort = status?.effort ?? usage?.effort ?? prof.effort ?? 'default';
    const used = usage?.context ?? status?.context ?? null;
    const window = usage?.window ?? status?.window ?? (p.harness === 'codex' ? null : assumedWindow(p.model || model, used));
    const assumed = !usage?.window && !status?.window && window !== null;
    const lastHook = launch ? one<{ at: string | null }>(c.db, 'SELECT MAX(at) AS at FROM hook_events WHERE launch_id = ?', launch.id)?.at ?? null : null;
    const lastAt = [lastHook, usage?.at ?? null, status?.at ?? null].filter((x): x is string => !!x).sort().at(-1) ?? null;
    const launchedAt = launch ? launch.started_at ?? launch.requested_at : null;
    const collected = launch ? one<{ collected_at: string; bytes: number }>(c.db, 'SELECT collected_at, bytes FROM session_logs WHERE launch_id = ? AND collected_at IS NOT NULL AND json_array_length(files) > 0', launch.id) : undefined;
    let rss: number | null = null;
    if (!done && p.adapter_ref) {
      const pr = procs();
      const pid = pr.pane(p.adapter_ref);
      rss = pr.table && pid ? treeRss(pr.table, pid) : null;
    }
    return {
      id: p.id, task: p.task_id, role: p.role, label: p.role === 'advisor' ? advisorLabel(c.db, p) : task ? labelOf(c.db, task, p.role) : p.role, agent: p.agent_name, client: cl,
      harness: p.harness, model, effort, profile: profileName(resolve(p.profile)),
      state: st.state, stateText: st.text, since: st.since, sinceAgo: st.since ? ago(st.since) : '',
      background: bg,
      context: { used, window, assumed, pct: used !== null && window ? Math.min(100, Math.round((used / window) * 100)) : null },
      used: usage ? usage.total : null,
      launchedAt, launchedAgo: launchedAt ? ago(launchedAt) : '',
      lastAt, lastAgo: lastAt ? ago(lastAt) : '',
      rss, done,
      attach: !done && p.adapter_ref ? c.adapter.attachCommand(p.adapter_ref) : null,
      standing: standingOf(c, p),
      logs: collected ? { collectedAt: collected.collected_at, bytes: collected.bytes } : null,
      logsAgo: collected ? ago(collected.collected_at) : '',
    };
  });
}

/** What a click on a standing session's row opens: its advisor pane, or its workspace's writer pane. */
function standingOf(c: Ctx, p: ParticipantRow): AgentRow['standing'] {
  if (p.role === 'advisor') return advisorStanding(c, p);
  const writer = writerWorkspace(c.db, p);
  return writer ? { kind: 'writer', client: writer } : null;
}

const STATE_ORDER: Record<AgentState, number> = { permission: 0, dialog: 1, typed: 2, working: 3, background: 4, idle: 5, starting: 6, unknown: 7, failed: 8, exited: 9 };

/** Rows filtered and sorted as asked. A state filter of idle also matches a session idle on background work. */
export function filterRows(rows: AgentRow[], f: AgentFilter): AgentRow[] {
  const out = rows.filter((r) => (f.all || !r.done)
    && (!f.task || r.task === f.task || r.task.startsWith(`${f.task}.`))
    && (!f.state || r.state === f.state || (f.state === 'idle' && r.state === 'background'))
    && (!f.profile || r.profile === f.profile || r.profile === profileName(resolve(f.profile.replace(/^~(?=\/|$)/, homedir())))));
  const by = f.sort ?? 'task';
  const cmp: Record<AgentSort, (a: AgentRow, b: AgentRow) => number> = {
    task: (a, b) => a.task.localeCompare(b.task, undefined, { numeric: true }) || a.role.localeCompare(b.role),
    state: (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.since ?? '').localeCompare(b.since ?? ''),
    profile: (a, b) => a.profile.localeCompare(b.profile) || a.task.localeCompare(b.task, undefined, { numeric: true }),
    context: (a, b) => (b.context.pct ?? -1) - (a.context.pct ?? -1),
    age: (a, b) => (a.launchedAt ?? '').localeCompare(b.launchedAt ?? ''),
  };
  return out.sort((a, b) => cmp[by](a, b) || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- the profiles

export interface WindowView extends QuotaWindow {
  /** The provider's figure, or Callboard's own count. */
  source: 'provider' | 'callboard';
  /** The window has reset since the provider reported it, so its figure is out of date. */
  stale: boolean;
  /** Tokens Callboard's sessions on this profile used in the window, overall and by task, largest first. */
  share: { total: number; tasks: { task: string; tokens: number }[] };
  /** "resets in 2h 10m", or that it has reset since the report; '' for Callboard's own windows. */
  resets: string;
}

export interface ProfileView {
  harness: string;
  /** As ~/.claude. */
  profile: string;
  path: string;
  clients: string[];
  /** Where the windows' figures come from, in words. */
  source: string;
  /** When the provider last reported them; null when Callboard has no report. */
  reportedAt: string | null;
  reportedAgo: string;
  windows: WindowView[];
  /** Callboard's sessions on this profile now running. */
  running: number;
}

/** Codex: the account's latest rate-limit report in the profile's newest rollout, read from its end; any rollout, not only Callboard's, holds the same account's limits. */
const newestCache = new Map<string, { size: number; limits: Record<string, Limits> }>();
export function newestRolloutLimits(profile: string): Record<string, Limits> {
  const root = join(profile, 'sessions');
  let newest: string | null = null;
  const latestDir = (dir: string): string | null => {
    try {
      const names = readdirSync(dir).filter((n) => /^\d+$/.test(n)).sort();
      return names.length ? join(dir, names.at(-1)!) : null;
    } catch {
      return null;
    }
  };
  const day = latestDir(latestDir(latestDir(root) ?? '') ?? '');
  if (day) {
    let best = -1;
    try {
      for (const n of readdirSync(day)) {
        if (!n.endsWith('.jsonl')) continue;
        const m = statSync(join(day, n)).mtimeMs;
        if (m > best) [best, newest] = [m, join(day, n)];
      }
    } catch {
      /* unreadable */
    }
  }
  if (!newest) return {};
  let size = 0;
  try {
    size = statSync(newest).size;
  } catch {
    return {};
  }
  const hit = newestCache.get(newest);
  if (hit && hit.size === size) return hit.limits;
  // Only the end: a rate-limit report comes with every token count.
  const from = Math.max(0, size - 512 * 1024);
  const u = newUsage();
  try {
    readAppended(newest, from, (l) => {
      if (l.includes('"rate_limits"')) codexLine(u, l);
    });
  } catch {
    return {};
  }
  newestCache.set(newest, { size, limits: u.limits });
  return u.limits;
}

/** Each profile in view, with its provider's windows (or Callboard's own count) and Callboard's share of each. */
export function profileViews(c: Ctx, client?: string | null, rows?: AgentRow[]): ProfileView[] {
  const clients = all<{ name: string; claude_profile: string | null; codex_profile: string | null; fake_profile: string | null }>(c.db, 'SELECT * FROM clients ORDER BY name')
    .filter((x) => client == null || x.name === client);
  const profiles = new Map<string, { harness: HarnessName; path: string; clients: Set<string> }>();
  const add = (harness: HarnessName, path: string, cl: string) => {
    const p = resolve(path);
    const k = `${harness}\0${p}`;
    const e = profiles.get(k) ?? { harness, path: p, clients: new Set<string>() };
    e.clients.add(cl);
    profiles.set(k, e);
  };
  for (const x of clients) {
    if (x.claude_profile) add('claude', x.claude_profile, x.name);
    if (x.codex_profile) add('codex', x.codex_profile, x.name);
    if (x.fake_profile) add('fake', x.fake_profile, x.name);
  }
  // The launches on each profile in the last week and a day, with their task: the share's sessions.
  const since = new Date(nowMs() - KEEP_MS).toISOString();
  const launches = all<{ id: number; harness: HarnessName; profile: string; task_id: string; client: string; status: string }>(c.db,
    `SELECT l.id, p.harness, p.profile, p.task_id, i.client, p.status FROM launches l JOIN participants p ON p.id = l.participant_id
     JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE l.requested_at >= ? OR p.status = 'running'`, since)
    .filter((l) => client == null || l.client === client);
  for (const l of launches) add(l.harness, l.profile, l.client);
  const live = rows ?? agentRows(c, client);
  const out: ProfileView[] = [];
  for (const e of profiles.values()) {
    const mine = launches.filter((l) => l.harness === e.harness && resolve(l.profile) === e.path);
    const usages = mine.map((l) => ({ task: l.task_id, u: launchUsage(c.db, l.id) })).filter((x): x is { task: string; u: LaunchUsage } => !!x.u);
    // The provider's latest report: Codex's from the rollouts, Claude's from the status line.
    let report: Limits | null = null;
    let source: string;
    if (e.harness === 'codex') {
      // Each limit's latest report, whole: a window it no longer reports (a secondary now null) is gone.
      const reports = [...usages.flatMap((x) => Object.entries(x.u.limits)), ...Object.entries(newestRolloutLimits(e.path))];
      const latest = new Map<string, Limits>();
      for (const [id, r] of reports) {
        const have = latest.get(id);
        if (!have || have.at < r.at) latest.set(id, r);
      }
      const ws = [...latest.values()];
      report = ws.length ? { at: ws.map((x) => x.at).sort().at(-1)!, windows: ws.flatMap((x) => x.windows) } : null;
      source = report ? 'reported by Codex in its session logs' : 'Codex has not reported its limits in a session log on this profile yet';
    } else if (e.harness === 'agy') {
      source = "not read: Callboard reads neither agy's quota nor its sessions' use yet";
    } else {
      const records = mine.map((l) => readStatus(c.db, l.id)).filter((r): r is StatusRecord => !!r?.limits).sort((a, b) => a.at.localeCompare(b.at));
      report = records.at(-1)?.limits ?? null;
      source = report
        ? 'reported by Claude Code to the status line of a session Callboard launched'
        : e.harness === 'fake'
          ? 'measured by Callboard, not the provider\'s quota (the test harness reports none)'
          : 'measured by Callboard, not the provider\'s quota: Claude Code reports its limits to the status line only for a subscription, after a reply, and none has yet';
    }
    const shareOf = (startMs: number) => {
      const by = new Map<string, number>();
      for (const x of usages) {
        let n = 0;
        for (const [k, v] of Object.entries(x.u.buckets)) if (Number(k) + BUCKET_MS > startMs) n += v;
        if (n > 0) by.set(x.task, (by.get(x.task) ?? 0) + n);
      }
      const tasks = [...by].map(([task, t]) => ({ task, tokens: t })).sort((a, b) => b.tokens - a.tokens);
      return { total: tasks.reduce((s, t) => s + t.tokens, 0), tasks };
    };
    const windows: WindowView[] = report
      ? report.windows.map((w) => {
          const reset = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
          const start = Number.isFinite(reset) && w.minutes ? reset - w.minutes * 60_000 : nowMs() - (w.minutes ?? 300) * 60_000;
          const v = { ...w, source: 'provider' as const, stale: Number.isFinite(reset) && reset < nowMs(), share: shareOf(start), resets: '' };
          return { ...v, resets: resetText(v) };
        })
      : [{ key: 'last-5h', label: 'last 5 hours', minutes: 300 }, { key: 'last-7d', label: 'last 7 days', minutes: 10080 }].map((w) => ({
          ...w, usedPct: NaN, resetsAt: null, source: 'callboard' as const, stale: false, share: shareOf(nowMs() - w.minutes * 60_000), resets: '',
        }));
    out.push({
      harness: e.harness, profile: profileName(e.path), path: e.path, clients: [...e.clients].sort(), source,
      reportedAt: report?.at ?? null, reportedAgo: report ? ago(report.at) : '', windows,
      running: live.filter((r) => !r.done && r.harness === e.harness && r.profile === profileName(e.path)).length,
    });
  }
  return out.sort((a, b) => a.profile.localeCompare(b.profile) || a.harness.localeCompare(b.harness));
}

// ---------------------------------------------------------------- the view, and its text

export interface AgentsView {
  sessions: AgentRow[];
  /** Ended, exited, or failed sessions left out of sessions. */
  hidden: number;
  profiles: ProfileView[];
  /** When the watcher last read the sessions' files; null when it never has. */
  readAt: string | null;
  readAgo: string;
}

export function agentsView(c: Ctx, f: AgentFilter = {}, procs?: () => Procs): AgentsView {
  const client = viewOf(c.db, f.client ?? undefined).client;
  const rows = agentRows(c, client, procs);
  const sessions = filterRows(rows, { ...f, all: true });
  const shown = f.all ? sessions : sessions.filter((r) => !r.done);
  const readAt = one<{ at: string | null }>(c.db, 'SELECT MAX(read_at) AS at FROM session_usage')?.at ?? null;
  return {
    sessions: shown,
    hidden: sessions.length - shown.length,
    profiles: profileViews(c, client, rows).filter((p) => !f.profile || p.profile === f.profile || p.path === resolve(f.profile.replace(/^~(?=\/|$)/, homedir()))),
    readAt,
    readAgo: readAt ? ago(readAt) : '',
  };
}

/** A bar of `width` cells for a percentage: "████░░░░░░". */
export function bar(pct: number | null, width = 10): string {
  if (pct === null || !Number.isFinite(pct)) return '·'.repeat(width);
  const n = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return '█'.repeat(n) + '░'.repeat(width - n);
}

export function contextText(r: AgentRow): string {
  const c = r.context;
  if (c.used === null) return 'no reading yet';
  return `${bar(c.pct)} ${tokens(c.used)}${c.window ? ` of ${tokens(c.window)}${c.assumed ? ' (assumed)' : ''} (${c.pct}%)` : ''}`;
}

/** "in 2h 10m", "at 14:05 (passed)". */
function resetText(w: QuotaWindow): string {
  if (!w.resetsAt) return '';
  const left = (Date.parse(w.resetsAt) - nowMs()) / 1000;
  return left > 0 ? `resets in ${duration(left)}` : `reset ${ago(w.resetsAt)}; no newer report`;
}

export function windowText(w: WindowView): string {
  const share = w.share.total ? `Callboard's sessions used ${tokens(w.share.total)} tokens (${w.share.tasks.slice(0, 3).map((t) => `${t.task} ${tokens(t.tokens)}`).join(', ')}${w.share.tasks.length > 3 ? ', …' : ''})` : 'no tokens used by Callboard\'s sessions';
  if (w.source === 'callboard') return `${w.label}: ${share}`;
  return `${w.label}: ${bar(w.usedPct)} ${Math.round(w.usedPct)}% used${w.stale ? ' (out of date)' : ''}, ${w.resets}; ${share}`;
}

/** callboard agents. */
export function agentsText(c: Ctx, f: AgentFilter = {}): string {
  const v = agentsView(c, f);
  const out: string[] = [];
  const scope = v.sessions.length ? '' : `No ${f.all ? '' : 'running '}sessions${f.task || f.state || f.profile ? ' match' : ''}${v.hidden ? ` (${v.hidden} ended: callboard agents --all lists them)` : ''}.`;
  out.push(`Sessions${v.readAt ? ` · token counts read ${ago(v.readAt)} by the watcher` : ' · the watcher has not read any session\'s token counts yet (callboard watch)'}`);
  if (scope) out.push(`  ${scope}`);
  for (const r of v.sessions) {
    out.push(`  ${r.id}  ${r.agent} (${r.label})`);
    out.push(`    type     ${r.harness} · ${r.model} · effort ${r.effort} · ${r.profile}`);
    out.push(`    state    ${r.stateText}${r.since ? ` · since ${r.sinceAgo}` : ''}`);
    out.push(`    context  ${contextText(r)} · ${tokens(r.used)} tokens used in the session`);
    out.push(`    age      launched ${r.launchedAgo || 'never'} · last active ${r.lastAgo || 'never'}${r.rss !== null ? ` · memory ${fmt(r.rss)}` : ''}`);
    if (r.logs) out.push(`    logs     deleted ${r.logsAgo} (${fmt(r.logs.bytes)}), after its task closed: its use is as Callboard read it`);
    if (r.attach) out.push(`    open     ${r.attach}`);
  }
  if (v.sessions.length && v.hidden) out.push(`  ${v.hidden} ended session${v.hidden === 1 ? '' : 's'} not shown: callboard agents --all`);
  out.push('');
  out.push('Profiles');
  if (!v.profiles.length) out.push('  No profile is bound to a workspace in view (callboard workspace set).');
  for (const p of v.profiles) {
    out.push(`  ${p.profile} (${p.harness}; workspace ${p.clients.join(', ')}) · ${p.running} running`);
    out.push(`    ${p.source}${p.reportedAt ? `, ${p.reportedAgo}` : ''}`);
    for (const w of p.windows) out.push(`    ${windowText(w)}`);
  }
  return out.join('\n');
}
