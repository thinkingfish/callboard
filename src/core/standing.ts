// A delegate's own record, per workspace: the standing instructions the
// developer gave it beyond the delegation kinds, its working notes, and the
// handoff a fresh session resumes from. Pure: src/standing.ts reads and
// writes the database, and gathers what the handoff renders.

/** What a standing instruction is: a grant of something beyond the delegation kinds, a rule, a preference, or a fact about the developer's setup. */
export const STANDING_KINDS = ['grant', 'rule', 'preference', 'setup'] as const;
export type StandingKind = (typeof STANDING_KINDS)[number];

export function isStandingKind(s: string): s is StandingKind {
  return (STANDING_KINDS as readonly string[]).includes(s);
}

/** What a working note is: something the delegate waits on, a promise it made, something to check, or any other note. */
export const WORKNOTE_KINDS = ['waiting', 'promise', 'check', 'note'] as const;
export type WorknoteKind = (typeof WORKNOTE_KINDS)[number];

export function isWorknoteKind(s: string): s is WorknoteKind {
  return (WORKNOTE_KINDS as readonly string[]).includes(s);
}

/** Characters each field may hold. */
export const LIMITS = { topic: 60, text: 600, source: 600, use: 300, worknote: 300 } as const;

export interface StandingRow {
  id: number;
  client: string;
  agent: string;
  kind: StandingKind;
  topic: string;
  text: string;
  /** The developer's words it came from. */
  source: string;
  /** The day they said them, YYYY-MM-DD. */
  source_on: string;
  /** An expiry, or null. */
  ends_at: string | null;
  /** "These tasks only": a JSON list of task IDs, or []. */
  tasks_json: string;
  created_at: string;
  updated_at: string;
  /** Revoked or retired by hand. */
  ended_at: string | null;
  /** developer, or the agent's name. */
  ended_by: string | null;
}

export interface WorknoteRow {
  id: number;
  client: string;
  agent: string;
  kind: WorknoteKind;
  task_id: string | null;
  text: string;
  created_at: string;
  updated_at: string;
  done_at: string | null;
  done_note: string | null;
}

export type StandingState = 'in force' | 'expired' | 'tasks done' | 'ended';

export function tasksOf(s: Pick<StandingRow, 'tasks_json'>): string[] {
  try {
    const v = JSON.parse(s.tasks_json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Where an instruction stands, computed when read so nothing has to sweep
 * it: ended by hand, past its expiry, every task it names done, or in force.
 */
export function standingState(s: StandingRow, nowMs: number, open: (task: string) => boolean): StandingState {
  if (s.ended_at) return 'ended';
  if (s.ends_at && Date.parse(s.ends_at) <= nowMs) return 'expired';
  const tasks = tasksOf(s);
  if (tasks.length && !tasks.some(open)) return 'tasks done';
  return 'in force';
}

/** The number a ref names: G12, g12, or 12 for an instruction (letter G); F3 for a working note (letter F). Null when it names none. */
export function parseRef(ref: string, letter: 'G' | 'F'): number | null {
  const m = new RegExp(`^(?:${letter}|${letter.toLowerCase()})?(\\d+)$`).exec(ref.trim());
  return m ? Number(m[1]) : null;
}

const length = (field: string, v: string, limit: number) => (v.length > limit ? `the ${field} is ${v.length} characters; the limit is ${limit}` : null);

/** What is wrong with an instruction's fields, or null. A change names only the fields it changes. */
export function standingProblem(f: { topic?: string; text?: string; source?: string }): string | null {
  if (f.topic !== undefined) {
    if (!f.topic.trim()) return 'the topic is empty';
    if (/\n/.test(f.topic)) return 'the topic is one line';
    const p = length('topic', f.topic.trim(), LIMITS.topic);
    if (p) return p;
  }
  if (f.text !== undefined) {
    if (!f.text.trim()) return 'the text is empty';
    const p = length('text', f.text.trim(), LIMITS.text);
    if (p) return p;
  }
  if (f.source !== undefined) {
    if (!f.source.trim()) return '--because is empty: quote the developer\'s words';
    const p = length('quote in --because', f.source.trim(), LIMITS.source);
    if (p) return p;
  }
  return null;
}

/** An instruction's end, as shown: "until <time>", "for demo.2 only", or null when it has none. */
export function endLabel(s: Pick<StandingRow, 'ends_at' | 'tasks_json'>): string | null {
  if (s.ends_at) return `until ${s.ends_at}`;
  const tasks = tasksOf(s);
  return tasks.length ? `for ${tasks.join(', ')} only` : null;
}

/** "used 7 times, last 2026-12-12 on demo.2", or "never used". */
export function usesLabel(n: number, last: { at: string; task: string | null } | null): string {
  if (!n || !last) return 'never used';
  return `used ${n === 1 ? 'once' : `${n} times`}, last ${last.at.slice(0, 10)}${last.task ? ` on ${last.task}` : ''}`;
}

// ---------------------------------------------------------------- the handoff

export interface HandoffData {
  agent: string;
  client: string;
  now: string;
  lastHandoff: string | null;
  delegations: { kind: string; scope: string }[];
  instructions: { ref: string; kind: StandingKind; topic: string; text: string; source: string; sourceOn: string; end: string | null; uses: string }[];
  /** Instructions that stopped being in force since the last handoff. */
  ended: { ref: string; topic: string; why: string }[];
  notes: { ref: string; kind: WorknoteKind; task: string | null; taskState: string | null; text: string; at: string }[];
  /** Items the delegate holds; those gone stale or taken back are the developer's now. */
  held: { kind: string; task: string; text: string; command: string; state: 'held' | 'stale' | 'taken back' }[];
  questions: {
    open: { ref: string; text: string; task: string | null; at: string; files: string[] }[];
    answered: { ref: string; text: string; task: string | null; answer: string; at: string }[];
  };
  tasks: { id: string; title: string; state: string; why: string[] }[];
  /** What this handoff saw, which the next one is measured against: the instructions not in force, and the questions answered. */
  seen: HandoffSeen;
}

/** The command that shows a delegate its handoff, as each reply to its question names it. */
export function handoffCommand(agent: string, client: string): string {
  return `callboard delegate handoff --as ${agent} --workspace ${client}`;
}

export interface HandoffSeen { stopped: number[]; answered: number[] }

const KIND_HEADS: Record<StandingKind, string> = { grant: 'Grants', rule: 'Rules', preference: 'Preferences', setup: 'The developer\'s setup' };
const NOTE_HEADS: Record<WorknoteKind, string> = { waiting: 'Waiting', promise: 'Promises', check: 'To check', note: 'Notes' };

const sentence = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;

/**
 * The handoff as Markdown: who and when, then each part a fresh session of
 * any harness resumes from, in a fixed order, and the commands that refresh
 * each part. It reads only what it is given; gatherHandoff reads the
 * database, and a task's stage from its review thread.
 */
export function renderHandoff(h: HandoffData): string {
  // Every command names the workspace: a delegate of two needs it, and one of one runs it unchanged.
  const as = `--as ${h.agent} --workspace ${h.client}`;
  const out: string[] = [`# Handoff for ${h.agent} in workspace ${h.client}`, ''];
  out.push(`Written ${h.now}; ${h.lastHandoff ? `the last handoff was ${h.lastHandoff}.` : 'This is its first recorded handoff.'}`);
  out.push('', `You are ${h.agent}, a delegate of the developer in workspace ${h.client}. Everything below is from Callboard's records (its database, and each task's review thread for its stage): resume from it, and keep it current with the commands at the end.`);

  out.push('', '## Delegations', '');
  if (h.delegations.length) for (const d of h.delegations) out.push(`- ${d.kind}: ${d.scope}`);
  else out.push('None: you hold no delegation in this workspace.');

  out.push('', '## Standing instructions', '');
  if (!h.instructions.length) out.push('None in force.');
  for (const k of STANDING_KINDS) {
    const of = h.instructions.filter((i) => i.kind === k);
    if (!of.length) continue;
    out.push(`### ${KIND_HEADS[k]}`, '');
    for (const i of of) {
      out.push(`- ${i.ref} ${i.topic}: ${i.text}`);
      out.push(`  From the developer, ${i.sourceOn}: "${i.source}".${i.end ? ` ${sentence(i.end)}.` : ''} ${sentence(i.uses)}.`);
    }
    out.push('');
  }
  if (h.ended.length) {
    if (out.at(-1) !== '') out.push('');
    out.push('Ended since the last handoff; stop following them:', '');
    for (const e of h.ended) out.push(`- ${e.ref} ${e.topic}: ${e.why}`);
  }
  if (out.at(-1) === '') out.pop();

  out.push('', '## Working notes', '');
  if (!h.notes.length) out.push('None open.');
  for (const k of WORKNOTE_KINDS) {
    const of = h.notes.filter((n) => n.kind === k);
    if (!of.length) continue;
    out.push(`### ${NOTE_HEADS[k]}`, '');
    for (const n of of) out.push(`- ${n.ref}${n.task ? ` on ${n.task}${n.taskState ? ` (${n.taskState})` : ''}` : ''}: ${n.text}`);
    out.push('');
  }
  if (out.at(-1) === '') out.pop();

  out.push('', '## Items you hold', '');
  const held = h.held.filter((i) => i.state === 'held');
  const back = h.held.filter((i) => i.state !== 'held');
  if (!held.length && !back.length) out.push('None.');
  for (const i of held) out.push(`- [${i.kind}] ${i.task}: ${i.text}`, `  Run: ${i.command}`);
  if (back.length) {
    if (held.length) out.push('');
    out.push('Back with the developer (gone stale, or taken back); leave them:', '');
    for (const i of back) out.push(`- [${i.kind}] ${i.task}: ${i.text} (${i.state === 'stale' ? 'gone stale' : 'taken back'})`);
  }

  out.push('', '## Questions to the developer', '');
  const { open, answered } = h.questions;
  if (!open.length && !answered.length) out.push('None open, and none answered since the last handoff.');
  if (open.length) {
    out.push('Open:', '');
    for (const x of open) out.push(`- ${x.ref}${x.task ? ` on ${x.task}` : ''}: ${x.text}${x.files.length ? ` (attached: ${x.files.join(', ')})` : ''}`);
  }
  if (answered.length) {
    if (open.length) out.push('');
    out.push('Answered since the last handoff:', '');
    for (const x of answered) out.push(`- ${x.ref}${x.task ? ` on ${x.task}` : ''}: ${x.text}`, `  Answer: ${x.answer}`);
  }

  out.push('', '## Tasks you follow', '');
  if (!h.tasks.length) out.push('None.');
  for (const t of h.tasks) out.push(`- ${t.id}${t.title ? ` "${t.title}"` : ''}: ${t.state} (${t.why.join('; ')})`);

  out.push('', '## To resume', '');
  out.push(
    `- This handoff again: callboard delegate handoff ${as} (records it; --peek does not)`,
    `- Every answer you were given, again: callboard delegate handoff ${as} --answers`,
    `- Instructions in force, with their uses: callboard instruction list ${as}`,
    `- When you act under one: callboard instruction use G<n> --task <task> ${as}`,
    `- Your working notes: callboard worknote list ${as}; add one: callboard worknote add --kind waiting|promise|check|note [--task <task>] "<text>" ${as}`,
    `- A note done: callboard worknote done F<n> ${as}`,
    `- The items you hold: callboard delegated --workspace ${h.client}`,
    `- A question for the developer that names no task: callboard ask ${as} [--file <path>] "<question>" [--context "<what it rests on>"]`,
  );
  return `${out.join('\n')}\n`;
}
