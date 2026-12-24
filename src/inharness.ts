// Work a session waits on inside its harness: a subagent it started in the
// background, or a background task or monitor of its own. None of it need
// show in the session's process tree (src/background.ts), so it is read from
// the session's own records, which the watcher already reads for usage
// (src/agents.ts). Only IDs, times, kinds, statuses, and a short label (a
// subagent's description or name, a task's command) are kept; no message
// text is read beyond them.
//
// Claude Code (observed with 2.1.332 and 2.1.333), in the session's transcript:
// - A tool call that may start background work: an assistant line's tool_use
//   block, Agent (or Task) with its description, Bash with run_in_background
//   and its command, Monitor with its description and command.
// - Its result, a user line whose tool_result names that tool use, carries
//   toolUseResult: an Agent run in the background has isAsync true (status
//   async_launched) and its agentId; a background Bash its backgroundTaskId;
//   a Monitor its taskId.
// - When the work ends, Claude Code queues a <task-notification> naming the
//   <task-id> and a <status> (completed, failed, killed): a queue-operation
//   line (enqueue), an attachment line (queued_command, commandMode
//   task-notification), and later a user line with the text. A notification
//   with no status, or status running, is progress (a persistent monitor's
//   event).
// - Work the session stops itself, with TaskStop, ends with no notification
//   (2.1.332 to 2.1.358): only the call's result says so, its toolUseResult
//   naming the task_id. A refused stop's toolUseResult is an error text.
// - A background subagent writes its own transcript beside the session's,
//   <session>/subagents/agent-<agentId>.jsonl; its last write is its progress.
//
// Codex (observed with 0.172), in the session's rollout:
// - An event_msg item_completed whose item is a SubAgentActivity: kind
//   started, interacted (a message sent to it), or completed, with
//   agent_thread_id and agent_path (/root/<task name>).
// - Each spawned subagent writes a rollout of its own, named by its thread,
//   under the same CODEX_HOME. Its turns are task_started and task_complete
//   (or turn_aborted) event_msg lines: it is working while its last turn has
//   started and not ended. Once its rollout is found, that is the answer:
//   the parent's interacted does not always start a turn (observed: a
//   message sent after the subagent's last turn ended, and no turn followed),
//   and the parent's completed is the same moment as the subagent's
//   task_complete.
// - Codex runs its notify program at the end of a subagent's turn too, with
//   the subagent's thread-id: src/engine.ts reads only the session's own
//   thread's turn ends (ownThread).
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findCodexRollout } from './adapters/harness.ts';
import { inside } from './paths.ts';
import { type DB } from './db.ts';
import { nowMs } from './clock.ts';
import { type ParticipantRow, all, q } from './store.ts';

export type WorkKind = 'subagent' | 'task' | 'monitor';

/** One piece of work a session waits on inside its harness. */
export interface Work {
  kind: WorkKind;
  /** What it is, for one line: a subagent's description or name, a task's command. */
  what: string;
  /** When it started (or, for a Codex subagent, when its current turn did). */
  since: string | null;
  /** Its latest sign of progress: a write to its own transcript or rollout, or a notification. */
  progress: string | null;
  /** A task's or monitor's command, which the process tree may show as well: one command counts once. */
  command?: string;
  /** Running now. A Claude Code entry is kept only while it runs; a Codex subagent's is kept closed, as it may be sent work again. */
  open: boolean;
  /** Codex: the subagent's own rollout, once found under the session's profile, and how far it has been read. */
  rollout?: string;
  offset?: number;
  /**
   * Codex: what the parent's records say, kept for when its rollout cannot
   * be read: whether it runs, since when, and the parent's latest record of it.
   */
  parentOpen?: boolean;
  parentSince?: string | null;
  parentAt?: string | null;
}

/** What the watcher keeps from a session's transcript or rollout about its in-harness work. */
export interface WorkState {
  /** Claude Code: tool calls that may start background work, by tool use ID, until their result says whether they did. */
  asked: Record<string, { kind: WorkKind; what: string; command?: string }>;
  /** Claude Code: TaskStop calls, by tool use ID, until their result says whether the task was stopped. */
  stops?: Record<string, true>;
  /** By task, agent, or thread ID. */
  work: Record<string, Work>;
  /**
   * Claude Code: work that ended here but started in another file of the
   * launch (a transcript before /clear), by ID: when it ended.
   */
  ended?: Record<string, string>;
}

export function newWorkState(): WorkState {
  return { asked: {}, work: {} };
}

const str = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);

/** A label or command on one line of at most `max` characters. */
export function oneLine(s: string, max = 60): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/** The tool calls whose result may start background work in Claude Code. */
function askedOf(name: string, input: Record<string, unknown>): { kind: WorkKind; what: string; command?: string } | null {
  if (name === 'Agent' || name === 'Task') {
    return { kind: 'subagent', what: oneLine(str(input['description']) ?? str(input['subagent_type']) ?? 'subagent') };
  }
  const command = str(input['command']);
  if (name === 'Bash' && (input['run_in_background'] === true || input['run_in_background'] === 'true') && command) {
    return { kind: 'task', what: oneLine(command), command: oneLine(command) };
  }
  if (name === 'Monitor') {
    return { kind: 'monitor', what: oneLine(str(input['description']) ?? command ?? 'monitor'), ...(command ? { command: oneLine(command) } : {}) };
  }
  return null;
}

/** The ID of the background work a tool result started, from its toolUseResult; null when it ran in the foreground. */
function startedId(kind: WorkKind, r: Record<string, unknown>): string | null {
  if (kind === 'subagent') return r['isAsync'] === true || r['status'] === 'async_launched' ? str(r['agentId']) : null;
  if (kind === 'task') return str(r['backgroundTaskId']);
  return str(r['taskId']);
}

/** Each <task-notification> in a text: its task ID and status (null when it names none). */
export function notifications(text: string): { id: string; status: string | null }[] {
  const out: { id: string; status: string | null }[] = [];
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(m[1]!)?.[1]?.trim();
    if (!id) continue;
    out.push({ id, status: /<status>([^<]+)<\/status>/.exec(m[1]!)?.[1]?.trim() ?? null });
  }
  return out;
}

/** Work that ended: forgotten, or, when it started in another file of the launch, kept as ended. */
function endWork(s: WorkState, id: string, at: string | null): void {
  if (s.work[id]) delete s.work[id];
  else (s.ended ??= {})[id] = at ?? '';
}

function notified(s: WorkState, text: string, at: string | null): void {
  for (const n of notifications(text)) {
    const w = s.work[n.id];
    if (n.status && n.status !== 'running') endWork(s, n.id, at);
    else if (w) w.progress = at ?? w.progress;
  }
}

/**
 * One line of a Claude Code transcript (the session's own, not a
 * subagent's): a background start, its result, or its end. Other lines are
 * skipped unparsed.
 */
export function claudeWorkLine(s: WorkState, line: string): void {
  if (!line.includes('"tool_use"') && !line.includes('"tool_result"') && !line.includes('task-notification')) return;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  if (d['isSidechain'] === true) return;
  const at = str(d['timestamp']);
  const type = d['type'];
  if (type === 'queue-operation') {
    if (d['operation'] === 'enqueue' && typeof d['content'] === 'string') notified(s, d['content'], at);
    return;
  }
  if (type === 'attachment') {
    const a = d['attachment'] as Record<string, unknown> | undefined;
    if (a?.['type'] === 'queued_command' && a['commandMode'] === 'task-notification' && typeof a['prompt'] === 'string') notified(s, a['prompt'], at);
    return;
  }
  const content = (d['message'] as { content?: unknown } | undefined)?.content;
  if (type === 'user' && typeof content === 'string') {
    notified(s, content, at);
    return;
  }
  if (!Array.isArray(content)) return;
  const blocks = content.filter((b): b is Record<string, unknown> => !!b && typeof b === 'object');
  if (type === 'assistant') {
    for (const b of blocks) {
      if (b['type'] !== 'tool_use' || typeof b['id'] !== 'string') continue;
      const asked = askedOf(String(b['name'] ?? ''), (b['input'] ?? {}) as Record<string, unknown>);
      if (asked) s.asked[b['id']] = asked;
      else if (b['name'] === 'TaskStop') (s.stops ??= {})[b['id']] = true;
    }
    return;
  }
  if (type !== 'user') return;
  const results = blocks.filter((b) => b['type'] === 'tool_result' && typeof b['tool_use_id'] === 'string');
  const r = d['toolUseResult'];
  for (const b of results) {
    const id = b['tool_use_id'] as string;
    if (s.stops?.[id]) {
      delete s.stops[id];
      const stopped = results.length === 1 && b['is_error'] !== true && r && typeof r === 'object' ? str((r as Record<string, unknown>)['task_id']) : null;
      if (stopped) endWork(s, stopped, at);
      continue;
    }
    const asked = s.asked[id];
    if (!asked) continue;
    delete s.asked[id];
    // toolUseResult belongs to the line's one result.
    if (results.length !== 1 || !r || typeof r !== 'object') continue;
    const started = startedId(asked.kind, r as Record<string, unknown>);
    if (started) s.work[started] = { ...asked, since: at, progress: at, open: true };
  }
  for (const b of blocks) {
    if (b['type'] === 'text' && typeof b['text'] === 'string' && b['text'].includes('<task-notification>')) notified(s, b['text'], at);
  }
}

/** The last segment of a Codex agent path: /root/reader_trial is reader_trial. */
function agentName(path: unknown): string {
  return str(typeof path === 'string' ? path.split('/').filter(Boolean).at(-1) : null) ?? 'subagent';
}

/** One line of a Codex session's rollout: a subagent started, sent work, or done. Other lines are skipped unparsed. */
export function codexWorkLine(s: WorkState, line: string): void {
  if (!line.includes('SubAgentActivity')) return;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const p = d['payload'] as Record<string, unknown> | undefined;
  const item = p?.['item'] as Record<string, unknown> | undefined;
  if (d['type'] !== 'event_msg' || p?.['type'] !== 'item_completed' || item?.['type'] !== 'SubAgentActivity') return;
  const id = str(item['agent_thread_id']);
  if (!id) return;
  const at = str(d['timestamp']);
  const kind = item['kind'];
  const w = s.work[id];
  if (kind === 'started' || kind === 'interacted') {
    if (!w) s.work[id] = { kind: 'subagent', what: oneLine(agentName(item['agent_path'])), since: at, progress: at, open: true, parentOpen: true, parentSince: at, parentAt: at };
    else {
      // A new stretch of work: the parent had it done, or its rollout says it was idle.
      if (!w.parentOpen || !w.open) w.parentSince = at;
      w.parentOpen = true;
      w.parentAt = at;
      if (!w.rollout) {
        if (!w.open) w.since = at;
        w.open = true;
        w.progress = at;
      }
    }
  } else if (kind === 'completed' && w) {
    w.parentOpen = false;
    w.parentAt = at;
    if (!w.rollout) w.open = false;
  }
}

/**
 * A Codex subagent whose rollout can no longer be read inside the profile:
 * the parent's records stand again, its timing too, so work the parent sent
 * after a quiet spell is not taken for quiet since then.
 */
function forgetRollout(w: Work): void {
  delete w.rollout;
  delete w.offset;
  if (w.parentOpen === undefined) return;
  // The current stretch began when the parent last started it: after a close, or later than the child was last seen starting
  // (a completion and a follow-up both since the last read).
  if (w.parentOpen && w.parentSince && (!w.open || !w.since || w.parentSince > w.since)) w.since = w.parentSince;
  w.open = w.parentOpen;
  if (w.parentAt && (!w.progress || w.parentAt > w.progress)) w.progress = w.parentAt;
}

/** One line of a Codex subagent's own rollout: every line is progress; its turns open and close it. */
export function codexSubagentLine(w: Work, line: string): void {
  const at = /^\{"timestamp":"([^"]+)"/.exec(line)?.[1] ?? null;
  if (at && (!w.progress || at > w.progress)) w.progress = at;
  if (!/"type":"(task_started|task_complete|turn_aborted)"/.test(line)) return;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const p = d['payload'] as Record<string, unknown> | undefined;
  if (d['type'] !== 'event_msg' || !p) return;
  if (p['type'] === 'task_started') {
    if (!w.open) w.since = str(d['timestamp']) ?? w.since;
    w.open = true;
  } else if (p['type'] === 'task_complete' || p['type'] === 'turn_aborted') {
    w.open = false;
  }
}

/**
 * The watcher's look beyond the session's own file: a Claude Code
 * subagent's progress is the last write to its transcript; a Codex
 * subagent's state is its own rollout, found inside the session's profile,
 * as the filesystem resolves it, and nowhere else, and read from where the
 * last look stopped. A rollout that can no longer be read there gives the
 * answer back to the parent's records.
 */
export function refreshWork(
  s: WorkState,
  harness: string,
  profile: string,
  transcript: string,
  readAppended: (path: string, offset: number, onLine: (line: string) => void) => number,
): void {
  const root = resolve(profile);
  for (const [id, w] of Object.entries(s.work)) {
    // An ID names a file: only one that cannot name a path is looked up.
    if (!/^[\w-]+$/.test(id)) continue;
    if (harness === 'codex') {
      // Checked on every read, as the filesystem resolves it: a link out of the profile is never followed.
      if (w.rollout && !inside(w.rollout, root)) forgetRollout(w);
      if (!w.rollout) {
        if (!w.open) continue;
        const found = findCodexRollout(root, id);
        if (!found || !inside(found, root)) continue;
        w.rollout = found;
        w.offset = 0;
      }
      try {
        w.offset = readAppended(w.rollout, w.offset ?? 0, (line) => codexSubagentLine(w, line));
      } catch {
        forgetRollout(w);
      }
    } else if (w.kind === 'subagent' && transcript.endsWith('.jsonl')) {
      const f = join(transcript.slice(0, -'.jsonl'.length), 'subagents', `agent-${id}.jsonl`);
      if (!inside(f, root)) continue; // not written yet, or a link out of the profile
      try {
        const at = new Date(statSync(f).mtimeMs).toISOString();
        if (!w.progress || at > w.progress) w.progress = at;
      } catch {
        /* removed meanwhile */
      }
    }
  }
}

/** The in-harness work a participant's current session waits on, as the watcher last read it. */
export function pendingWork(db: DB, part: ParticipantRow): (Work & { id: string })[] {
  const launch = q.latestLaunch(db, part.id);
  if (!launch) return [];
  const out: (Work & { id: string })[] = [];
  const ended = new Set<string>();
  for (const r of all<{ state: string }>(db, 'SELECT state FROM session_usage WHERE launch_id = ?', launch.id)) {
    let s: { work?: WorkState };
    try {
      s = JSON.parse(r.state) as { work?: WorkState };
    } catch {
      continue;
    }
    for (const id of Object.keys(s.work?.ended ?? {})) ended.add(id);
    for (const [id, w] of Object.entries(s.work?.work ?? {})) if (w.open) out.push({ ...w, id });
  }
  // Work that ended in another of the launch's files: Claude Code's /clear starts a new transcript, and the end lands there.
  return out.filter((w) => !ended.has(w.id));
}

/** Seconds since an ISO time; null when there is none. */
export function secondsSince(at: string | null): number | null {
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? Math.max(0, (nowMs() - ms) / 1000) : null;
}

/** "subagent: reader trial", "background task: npm run check", "monitor: wait for CI". */
export function workLabel(w: Pick<Work, 'kind' | 'what'>): string {
  return `${w.kind === 'task' ? 'background task' : w.kind}: ${w.what}`;
}
