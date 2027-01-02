// The commands that type into sessions and hear from them: hook, message, say,
// typing, release, and signal.
import { parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { now, openDbReadOnly } from '../db.ts';
import { declineMessage, deliverMessage, messageOf, messageTarget, messageTextRefusal, messagesText, parseMessageRef } from '../message.ts';
import { LANE_ENV } from '../lanes.ts';
import { nowMs } from '../clock.ts';
import { dbPath } from '../paths.ts';
import { writeSpool } from '../spool.ts';
import { q } from '../store.ts';
import { judgePrompts, judgeThread, peerHash, queuedAt } from '../adapters/harness.ts';
import { type Ctx, ingestSpool, receiptTimeout, refreshParticipants, releaseHold } from '../engine.ts';
import { clock } from '../view.ts';
import { holderText } from '../gate.ts';
import { awaitSay, excerpt, say as sayInto } from '../speakers.ts';
import { skillOfTool } from '../core/docs.ts';
import { type Acting, claimTyping, logDelegated, releaseOwn } from '../delegate.ts';
import { dismissRejection } from '../rejected.ts';
import { LOCK_WAIT_S, acting, args, die, notTaken, requester, say, stdinText, tickLock } from './common.ts';

export function hookCommand(argv: string[]): void {
  // Must never fail the harness: swallow every error.
  try {
    const harness = argv[0] ?? '';
    const a = parseArgs({ args: argv.slice(1), options: { launch: { type: 'string' } }, allowPositionals: true, strict: false });
    let payload: Record<string, unknown> = {};
    if (harness === 'codex') {
      payload = JSON.parse(a.positionals[a.positionals.length - 1] ?? '{}');
    } else {
      payload = JSON.parse(stdinText() || '{}');
    }
    let event: string, session: unknown;
    let prompts: string[] = [];
    let agyEvent: string | null = null;
    let transcript: unknown = payload['transcript_path'];
    if (harness === 'codex') {
      event = String(payload['type'] ?? '');
      session = payload['thread-id'];
      const msgs = payload['input-messages'];
      prompts = Array.isArray(msgs) ? msgs.map((m) => String(m)) : [];
    } else if (harness === 'agy') {
      // agy's payloads are camelCase, and it has no prompt hook: the first
      // model call of a turn (PreInvocation, invocationNum 0) carries the
      // prompt that started it in lastUserInput, which every later event of
      // the turn repeats (measured with 1.5.25). That call is the prompt's
      // receipt, under Claude Code's name for it.
      agyEvent = String(payload['hookEventName'] ?? '');
      session = payload['conversationId'];
      transcript = payload['transcriptPath'];
      const first = agyEvent === 'PreInvocation' && Number(payload['invocationNum']) === 0;
      event = first ? 'UserPromptSubmit' : agyEvent;
      if (first && payload['lastUserInput'] != null) prompts = [String(payload['lastUserInput'])];
      // agy reads a hook's output as JSON; an empty object changes nothing.
      process.stdout.write('{}\n');
    } else {
      event = String(payload['hook_event_name'] ?? '');
      session = payload['session_id'];
      if (payload['prompt'] != null) prompts = [String(payload['prompt'])];
    }
    const judged = judgePrompts(prompts);
    const peer = harness === 'claude' && prompts.length === 1 ? peerHash(prompts[0]!) : null;
    writeSpool('hook', {
      harness,
      launch: a.values['launch'] ?? process.env['CALLBOARD_LAUNCH'] ?? null,
      // The session's own launch, which ingest checks against the one named.
      session_launch: process.env['CALLBOARD_LAUNCH'] ?? null,
      event,
      session_id: session ?? null,
      transcript_path: transcript ?? null,
      ...(agyEvent ? { agy_event: agyEvent } : {}),
      notification_type: payload['notification_type'] ?? null,
      // A skills-mcp tool or the Skill tool: only the skill's name leaves the hook.
      skill: event === 'PostToolUse' ? skillOfTool(String(payload['tool_name'] ?? ''), payload['tool_input']) : null,
      // A draft written where the harness keeps its plans, which no one is told of: only its path leaves the hook.
      ...(event === 'PostToolUse' && harness === 'claude' ? planDraft(payload['tool_name'], payload['tool_input']) : {}),
      // Judged per prompt: a Codex turn can carry a Callboard prompt and a
      // typed one together, and Claude Code submits its own notifications.
      // Only nonces and flags leave the hook, never the text.
      ...judged,
      // Claude Code runs this hook when the session takes a prompt, which can be long after it was typed.
      ...(harness === 'claude' && judged.typed && typeof transcript === 'string' ? { typed_times: queuedAt(transcript, prompts[0] ?? '', nowMs()) } : {}),
      // It looks like another Claude session's message: its hash, by which ingest looks for Claude Code's own record of it. Until then it counts as typed.
      ...(peer ? { peer } : {}),
      // Codex reports every message of the thread so far: each one judged,
      // with a chained hash, so ingest judges only those it has not seen.
      ...(harness === 'codex' ? { messages: judgeThread(prompts) } : {}),
    });
  } catch {
    /* ignore */
  }
}

/** The file of a write into Claude Code's plan folder, under the session's own profile or the default one; nothing for any other tool call. */
export function planDraft(tool: unknown, input: unknown): { draft?: string } {
  const file = ['Write', 'Edit', 'MultiEdit'].includes(String(tool)) ? (input as { file_path?: unknown } | null)?.file_path : null;
  if (typeof file !== 'string') return {};
  const folders = [process.env['CLAUDE_CONFIG_DIR'], join(homedir(), '.claude')].filter((x): x is string => !!x).map((x) => `${join(x, 'plans')}/`);
  return folders.some((x) => file.startsWith(x)) ? { draft: file.slice(0, 500) } : {};
}

/** callboard message, as a session sends it. */
export function messageSignal(rest: string[]): void {
  const a = args(rest.slice(1), { task: { type: 'string' }, to: { type: 'string' }, file: { type: 'string' } });
  const usage = 'usage: message send --task <your task> --to <task>.<role> "<text>" | --file F';
  const from = process.env['CALLBOARD_PARTICIPANT'];
  if (!from) die('message send is a session\'s signal: from your own shell, type into the session yourself, or have a delegate use callboard say --as <agent>');
  if (!a.values.task || !a.values.to) die(usage);
  const words = a.positionals.join(' ');
  if (a.values.file !== undefined && words.trim()) die('give the text or --file, not both');
  let text = words;
  if (a.values.file !== undefined) {
    try {
      text = a.values.file === '-' ? stdinText() : readFileSync(a.values.file, 'utf8');
    } catch (e) {
      die(`cannot read ${a.values.file}: ${(e as Error).message}`);
    }
  }
  const bad = messageTextRefusal(text);
  if (bad) die(`message send: ${bad}. ${usage}`);
  // Outside a lane the database is there to read: a message that cannot go is refused now, not at the next pass.
  if (process.env[LANE_ENV] === undefined && existsSync(dbPath())) {
    const db = openDbReadOnly(dbPath());
    try {
      const r = messageTarget(db, a.values.task, a.values.to);
      if ('refuse' in r) die(`message send: ${r.refuse}`);
    } finally {
      db.close();
    }
  }
  writeSpool('message', { task: a.values.task, participant: from, launch: process.env['CALLBOARD_LAUNCH'] || null, to: a.values.to, text: text.trim(), at: now() });
  process.stdout.write(`message to ${a.values.to} queued: the developer, or an agent they let do it, approves it before Callboard delivers it, and you are told when it is delivered or declined. Keep working: do not wait for it.\n`);
  return;
}

/** callboard release. */
export function releaseCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // Someone typed into the session, so delivery to it was held.
  const p = q.participant(db, rest[0] ?? '');
  if (!p) die(`usage: release <participant>; no participant ${rest[0] ?? ''}`);
  const before = p.released_at;
  const by = acting as Acting | null;
  if (by) {
    const r = releaseOwn(db, p.id, by);
    if ('refuse' in r) die(r.refuse);
    logDelegated(db, by, `release of ${p.id}`, p.task_id, p.id);
    say('was' in r
      ? `${p.id} released (typed into at ${clock(r.was.at)}); the next pass may deliver to it, subject to the usual checks`
      : `${p.id} released; the next pass will not hold it for what you typed after announcing it at ${clock(r.announced)}, though the session reports it later. Before you type into it again, announce it again: callboard typing ${p.id} --as ${by.agent}`);
    return;
  }
  const was = releaseHold(db, p);
  // Codex's rollout dates a message when the session takes it, not when it was typed: one still waiting reads as typed after this.
  const waiting = p.harness === 'codex' ? '. A message Codex has not taken yet (it waits while a tool runs) can hold it when the turn ends; check then, and release it again if it is held' : '';
  say(was
    ? `${p.id} released (typed into at ${clock(was.at)}); the next pass may deliver to it, subject to the usual checks`
    : before
      ? `${p.id} was already released at ${clock(before)}, and nothing typed into it since holds it; prompts typed into it before now will not hold it${waiting}`
      : `${p.id} released; it was not held, and prompts typed into it before now will not hold it${waiting}`);
  return;
}

/** callboard signal. */
export function signalCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  if (rest[0] !== 'dismiss') die('usage: signal dismiss <id>');
  dismissRejection(db, Number(rest[1]));
  say('dismissed');
  return;
}

/** callboard say. */
export function sayCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // checkDelegated has confirmed the participant and the delegation.
  const a = args(rest, { file: { type: 'string' } });
  const p0 = q.participant(db, a.positionals[0]!)!;
  const words = a.positionals.slice(1).join(' ');
  if (a.values.file !== undefined && words) die('give the text or --file, not both');
  let text = words;
  if (a.values.file !== undefined) {
    try {
      text = readFileSync(a.values.file, 'utf8');
    } catch (e) {
      die(`cannot read ${a.values.file}: ${(e as Error).message}`);
    }
  }
  if (!text.trim()) die(`usage: say <participant> --as ${acting!.agent} "<text>" | --file F`);
  // Under the tick lock: no pass types into the session while say does.
  // A pass that is running finishes first; the watcher lets say in before its next one.
  const lock = tickLock(db, 'callboard say', say, (h) => say(`waiting up to ${LOCK_WAIT_S}s for the tick lock, which ${holderText(h)} holds`));
  if ('heldBy' in lock) die(`say: nothing was typed. ${notTaken(db, lock.heldBy)}`);
  let r: ReturnType<typeof sayInto>;
  try {
    ingestSpool(c);
    refreshParticipants(c);
    r = sayInto(c, q.participant(db, p0.id)!, acting!.agent, text);
  } finally {
    lock.release();
  }
  if ('refuse' in r) die(`say: ${r.refuse}`);
  logDelegated(db, acting!, `say M${r.id} to ${p0.agent_name}: "${excerpt(text, 60)}"`, p0.task_id, p0.id);
  const got = awaitSay(c, p0, r.id, Math.min(receiptTimeout(db), 30) * 1000);
  const release = `callboard release ${p0.id} --as ${acting!.agent}`;
  if (!got.ok && r.unsure) {
    die(`M${r.id} may have been typed into ${p0.agent_name}: tmux stopped answering part way, and ${got.why}. Look before you say it again: ${c.adapter.attachCommand(p0.adapter_ref!)}. Delivery to it is held until: ${release}`);
  }
  if (!got.ok) {
    die(`M${r.id} was typed into ${p0.agent_name}, but ${got.why}. Look: ${c.adapter.attachCommand(p0.adapter_ref!)}. Delivery to it is held until: ${release}`);
  }
  say(`M${r.id} said to ${p0.agent_name} (${got.receipt}). It answers in its chat: read it with ${c.adapter.readCommand(p0.adapter_ref!)}`);
  say(`Delivery to ${p0.id} is held until you are done: ${release}`);
  return;
}

/** callboard message. */
export function messageCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, ref] = rest;
  if (sub === 'list') {
    const a = args(rest.slice(1), { workspace: { type: 'string' }, all: { type: 'boolean' } });
    if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
    say(messagesText(db, a.values.workspace, a.values.all === true));
    return;
  }
  if (sub !== 'deliver' && sub !== 'decline') die('usage: message list [--workspace W] [--all] | message deliver X<n> [--file F|-] | message decline X<n> [--reason TEXT]');
  const id = parseMessageRef(ref);
  if (id === null) die(`usage: message ${sub} X<n>, as callboard attention names it`);
  const who = requester();
  const by = who.by === 'delegate' ? who.agent : 'developer';
  /** A delegate's decision, on both tasks. */
  const logBoth = (what: string) => {
    const a = acting as Acting | null;
    for (const task of a?.tasks ?? []) logDelegated(db, a!, what, task);
  };
  // Under the tick lock, as say: no pass types into the session while this does.
  const lock = tickLock(db, `callboard message ${sub}`, say, (h) => say(`waiting up to ${LOCK_WAIT_S}s for the tick lock, which ${holderText(h)} holds`));
  if ('heldBy' in lock) die(`message ${sub}: nothing was done. ${notTaken(db, lock.heldBy)}`);
  try {
    ingestSpool(c);
    refreshParticipants(c);
    if (sub === 'decline') {
      const a = args(rest.slice(2), { reason: { type: 'string' } });
      const r = declineMessage(c, id, by, a.values.reason ?? null);
      if ('refuse' in r) die(`message decline: ${r.refuse}`);
      logBoth(`decline of X${id} to ${messageOf(db, id)!.to_participant}`);
      say(`X${id} declined; ${r.told ? `Callboard tells ${r.told.agent_name} (${r.told.id}) at its next pass${a.values.reason ? ', with your reason' : ''}` : 'its sender\'s task is closed, so nobody is told'}`);
      return;
    }
    const a = args(rest.slice(2), { file: { type: 'string' } });
    let edited: string | null = null;
    if (a.values.file !== undefined) {
      try {
        edited = a.values.file === '-' ? stdinText() : readFileSync(a.values.file, 'utf8');
      } catch (e) {
        die(`cannot read ${a.values.file}: ${(e as Error).message}`);
      }
    }
    const r = deliverMessage(c, id, by, edited);
    if ('refuse' in r) die(`message deliver: ${r.refuse}`);
    const m = messageOf(db, id)!;
    const to = q.participant(db, m.to_participant)!;
    logBoth(`delivery of X${id} to ${to.id}${m.sent_text !== null ? ', edited,' : ''}`);
    if (r.waits === null) say(`X${id} typed into ${to.id} (${to.agent_name}) as H${r.handoff}${m.sent_text !== null ? ', with your edit' : ''}; Callboard tells the sender at its next pass`);
    else say(`X${id} waits for ${to.id}: ${r.waits}. Callboard types it once the session is idle; the sender is told then`);
  } finally {
    lock.release();
  }
  return;
}

/** callboard typing. */
export function typingCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const p = q.participant(db, rest[0]!)!;
  claimTyping(db, p, acting!.agent);
  say(`${p.id}: the hold your typing causes in the next 10 min is yours to release, with: callboard release ${p.id} --as ${acting!.agent}`);
  return;
}
