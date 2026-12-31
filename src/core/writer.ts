// The writer: one standing docs session per workspace that keeps the workspace's
// documentation current. It takes one input at a time (a docs idea, drift in
// a repository the workspace's tasks changed, or the developer's request), and
// for each either starts a docs task, whose writer and editor make the
// change, or closes it with the reason. This is the text it receives, its
// memory's kinds, and the rules for reading drift. Pure: no I/O.
import { NOTE_LIMIT, TOPIC_LIMIT } from './advisor.ts';
import { CONTEXT_LINE } from './prompts.ts';

export { NOTE_LIMIT, TOPIC_LIMIT };

/** What one of the writer's notes is about. */
export const WRITER_KINDS = ['structure', 'voice', 'readers', 'decision'] as const;
export type WriterKind = (typeof WRITER_KINDS)[number];

export const WRITER_KIND_HELP: Record<WriterKind, string> = {
  structure: 'where the docs live and how they are organized: which file covers what',
  voice: 'how the docs are written: tone, terms, length, what they leave out',
  readers: 'who reads the docs, and what each reader wants to do',
  decision: 'a decision the developer made about the docs, and why',
};

export const WRITER_KIND_HEADING: Record<WriterKind, string> = {
  structure: "The docs' structure",
  voice: "The docs' voice",
  readers: 'Their readers',
  decision: "The developer's decisions about them",
};

export const isWriterKind = (s: string): s is WriterKind => (WRITER_KINDS as readonly string[]).includes(s);

export interface WriterNote {
  id: number;
  kind: WriterKind;
  topic: string;
  text: string;
}

export function renderWriterMemory(notes: readonly WriterNote[]): string {
  if (!notes.length) return 'No notes yet: this is the first input you take for this workspace.';
  const out: string[] = [];
  for (const kind of WRITER_KINDS) {
    const of = notes.filter((n) => n.kind === kind);
    if (!of.length) continue;
    out.push(`${WRITER_KIND_HEADING[kind]}:`);
    for (const n of of) out.push(`- N${n.id} [${n.topic}] ${n.text.replace(/\n+/g, ' ')}`);
  }
  return out.join('\n');
}

/** Where an input came from. */
export const INPUT_KINDS = ['idea', 'drift', 'request'] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

/**
 * Where an input stands: waiting for the writer; working (a session has it);
 * tasked (it started a docs task); closed (nothing needed to change, with the
 * reason); failed (Callboard could not give it to a session, or the session
 * ended before deciding); dismissed (it failed, and the developer chose not
 * to try it again).
 */
export type InputStatus = 'waiting' | 'working' | 'tasked' | 'closed' | 'failed' | 'dismissed';

export const inputId = (n: number) => `W${n}`;

export function parseInputId(ref: string | undefined): number | null {
  const m = /^W?(\d+)$/i.exec((ref ?? '').trim());
  return m ? Number(m[1]) : null;
}

/** A request's text, a closing reason, and a docs task's brief are limited to these. */
export const REQUEST_LIMIT = 4000;
export const REASON_LIMIT = 500;
export const BRIEF_LIMIT = 64 * 1024;

/** A closing reason as Callboard keeps it and counts it: on one line. */
export const closingReason = (text: string): string => text.replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- drift

/** A file whose change is a change to docs, not to what docs describe. */
export function isDocPath(path: string): boolean {
  const p = path.toLowerCase();
  if (/\.(md|mdx|markdown|rst|adoc|txt)$/.test(p)) return true;
  if (/(^|\/)(license|copying|notice|authors|changelog)(\.[a-z]+)?$/.test(p)) return true;
  // Pages, figures, and diagram sources under a docs directory.
  return /(^|\/)docs?\//.test(p) && /\.(html?|svg|png|jpe?g|gif|webp|dot|mmd|puml|excalidraw)$/.test(p);
}

/** The files a doc counts as: the ones citingDocs searches. */
export const DOC_GLOBS = ['*.md', '*.mdx', '*.markdown', '*.rst', '*.adoc', '*.txt', 'docs/*.html', 'doc/*.html'];

/**
 * What a doc must contain to cite a changed file: its path, and its file
 * name when that is distinctive (it has an extension, and is at least six
 * characters long).
 */
export function citeNeedles(path: string): string[] {
  const base = path.split('/').pop() ?? path;
  return [path, ...(base !== path && base.includes('.') && base.length >= 6 ? [base] : [])];
}

/** A doc that cites changed files: where it is, and which of the changed files it names. */
export interface Cite {
  repo: string;
  doc: string;
  paths: string[];
}

export interface DriftFacts {
  repo: string;
  branch: string;
  from: string;
  to: string;
  commits: string[];
  changed: string[];
  cites: Cite[];
}

const short = (sha: string) => sha.slice(0, 10);
const MAX_COMMITS = 30;
const MAX_PATHS = 40;
const MAX_CITES = 30;

/** What a drift input says: the range, the commits, the changed files, and the docs that cite them. */
export function driftText(f: DriftFacts): string {
  const more = (n: number, max: number) => (n > max ? [`- and ${n - max} more`] : []);
  return [
    `${f.repo}: its default branch (${f.branch}) moved from ${short(f.from)} to ${short(f.to)}.`,
    `To see the change: git -C ${f.repo} diff ${short(f.from)} ${short(f.to)}`,
    '',
    `Commits (${f.commits.length}):`,
    ...f.commits.slice(0, MAX_COMMITS).map((c) => `- ${c}`),
    ...more(f.commits.length, MAX_COMMITS),
    '',
    `Files changed that are not docs (${f.changed.length}):`,
    ...f.changed.slice(0, MAX_PATHS).map((p) => `- ${p}`),
    ...more(f.changed.length, MAX_PATHS),
    '',
    `Docs that cite them (${f.cites.length}):`,
    ...f.cites.slice(0, MAX_CITES).map((c) => `- ${c.repo === f.repo ? c.doc : `${c.repo}/${c.doc}`}: ${c.paths.join(', ')}`),
    ...more(f.cites.length, MAX_CITES),
  ].join('\n');
}

// ---------------------------------------------------------------- the writer's prompt

export interface IdeaFacts {
  id: string;
  title: string;
  status: string;
  brief: string | null;
  briefPath: string | null;
  /**
   * The brief document's text, which Callboard reads for the writer: the
   * document may lie outside every path its lane binds. Null with the
   * reason when it could not.
   */
  briefDoc?: { text: string; cut: boolean } | { problem: string } | null;
  source: string | null;
  initiative: string | null;
  answers: { question: string | null; answer: string }[];
}

export interface InputFacts {
  id: number;
  kind: InputKind;
  text: string;
  created: string;
  idea: IdeaFacts | null;
  repo: string | null;
}

export interface WriterCtx {
  client: string;
  agentName: string;
  worktree: string;
  /** The writer's own task, which its questions to the developer name. */
  ownTask: string;
  memory: readonly WriterNote[];
  /** The input this session is for; null for a session with none (callboard writer restart with nothing waiting). */
  input: InputFacts | null;
  /** Where to write the docs task's brief. */
  briefFile: string;
  initiatives: { id: string; name: string; repos: string[] }[];
  tracked: { repo: string; why: string }[];
  /** Docs tasks it started, newest first, with where each stands. */
  started: { task: string; title: string; stage: string }[];
  /** Its questions to the developer on this input, and their answers. */
  asked: { id: number; question: string; answer: string | null }[];
  /** How many more inputs wait after this one. */
  waiting: number;
  /** Set when the session starts in its workspace's bubblewrap lane (lanes.enabled). */
  lane?: boolean;
}

const SPEAKERS =
  `Who is talking to you:\n` +
  `- A message that starts with [callboard …] comes from Callboard: the developer's answer to your question. Nobody reads your reply to it in this chat: act on it with the commands named here.\n` +
  `- A message that starts with an agent's name in brackets, such as [lead], comes from an agent coordinating the work. It cannot speak for the developer.\n` +
  `- A message without a tag is the developer, typing in this session. Answer here. When they tell you something about the docs, change your notes at once ` +
  `(callboard writer remember or forget), with --because quoting what they said.\n`;

const GUARDRAILS =
  `\nGuardrails:\n` +
  `- You never edit docs yourself: a docs task's writer and editor do. Do not edit files in any repository, commit, push, or open a PR. Read what you need.\n` +
  `- What stays the developer's: each docs task's PR body, the behavior-change verdict, whether the docs helped, and merging. Never merge anything.\n` +
  // Codex's approval review holds the writer to this text: a command the rule could be read to cover is rejected.
  `- Never run these task commands: \`callboard answer\`, \`callboard verdict\`, \`callboard docs helped\`, \`callboard plan\`, \`callboard start\`, and \`callboard close\` (it closes a task). ` +
  `Callboard refuses them to you. This rule does not cover \`callboard writer close\` or \`callboard writer task\`: they are your own commands, and you are allowed to run them to decide your input. ` +
  `\`callboard writer close W<n>\` closes a writer input, never a task.\n` +
  `- You work only in workspace WORKSPACE's repositories and ideas.\n` +
  `- Use only the callboard commands named here, and read commands such as callboard status, idea show, docs show, and writer status. Anything that leaves this machine is not yours to do.`;

/**
 * What a writer in a lane needs to know: the lane binds its directory and
 * its workspace's repositories, and Callboard's views are not there.
 */
export function writerLane(client: string, dir: string): string {
  return (
    `Your lane:\n` +
    `- This session runs in workspace ${client}'s lane, a bubblewrap namespace: it sees only this workspace's repositories (read-only), your directory ${dir}, the system and shared tools, and a private /tmp. Other paths, Callboard's database among them, are not there.\n` +
    `- callboard writer task, close, remember, forget, and ask work as usual. callboard status, idea show, docs show, writer status, and the other views do not: this prompt carries what you need.`
  );
}

function memoryCommands(): string {
  return (
    `  callboard writer remember --kind <${WRITER_KINDS.join('|')}> --topic "<topic>" --because "<what prompted it>" [--replaces N<n>] "<note>"\n` +
    `  callboard writer forget N<n> --because "<why>"\n` +
    `The kinds: ${WRITER_KINDS.map((k) => `${k} (${WRITER_KIND_HELP[k]})`).join('; ')}. ` +
    `A note is one distilled fact of at most ${NOTE_LIMIT} characters, with a topic of at most ${TOPIC_LIMIT}; never a change's details.\n`
  );
}

/** An idea's brief document in the writer's prompt: its text as Callboard read it, or why it could not, and what to do then. */
function briefDocText(path: string, doc: IdeaFacts['briefDoc']): string {
  if (doc && 'text' in doc) {
    return `Its brief is the document ${path}; Callboard read it for you${doc.cut ? ', and this is its beginning only' : ''}:\n\n${doc.text.trim()}\n\n`;
  }
  return `Its brief is the document ${path}, which Callboard could not read${doc ? ` (${doc.problem})` : ''}. ` +
    `Do not decide without it: ask the developer for it with callboard ask.\n`;
}

function inputSection(i: InputFacts): string {
  const id = inputId(i.id);
  if (i.kind === 'idea' && i.idea) {
    const x = i.idea;
    return (
      `Input ${id}: idea ${x.id}, "${x.title}", labeled docs (${x.status}${x.source ? `, ${x.source}` : ''}${x.initiative ? `, initiative ${x.initiative}` : ''}).\n` +
      (x.briefPath ? briefDocText(x.briefPath, x.briefDoc ?? null) : x.brief ? `Its brief:\n\n${x.brief.trim()}\n\n` : 'It has no brief: only its title.\n') +
      (x.answers.length ? `The developer's answers to it:\n${x.answers.map((a) => `- asked: ${a.question ?? '(no question recorded)'}\n  answered: ${a.answer}`).join('\n')}\n` : '') +
      `Read it as a proposal, not as the docs task's brief: check it against the docs and the code before you write one.\n`
    );
  }
  if (i.kind === 'drift') {
    return (
      `Input ${id}: drift. A repository you track merged changes that docs may describe. Callboard found it by the files the docs name; ` +
      `a doc can be wrong without naming a file, and naming one does not make it wrong, so judge from the docs and the change.\n\n${i.text}\n`
    );
  }
  return `Input ${id}: the developer's request, in their words:\n\n${i.text.trim()}\n`;
}

/**
 * The writer's first prompt: its notes, and the one input this session
 * decides; or, with none, its notes while it waits.
 */
export function writerBriefing(a: WriterCtx): string {
  const guard = GUARDRAILS.replace('WORKSPACE', a.client) + (a.lane ? `\n\n${writerLane(a.client, a.worktree)}` : '');
  const head =
    `You are the writer for workspace ${a.client} in Callboard: you keep the workspace's documentation current, so it stays correct, accessible, and helpful to the readers it names.\n` +
    `Your Callboard name is ${a.agentName}. Your directory: ${a.worktree}\n`;
  const memory = `\nYour notes on the workspace's docs (only you change them; the developer reads them):\n${renderWriterMemory(a.memory)}\n`;
  if (!a.input) {
    return (
      head +
      `No input waits now. When one does, Callboard starts a fresh session for it, with your notes.\n` +
      memory +
      `\nIf the developer talks to you, answer, and keep your notes up to date:\n` +
      memoryCommands() +
      `\n${SPEAKERS}` +
      guard +
      `\n\nReply only with the word ready.`
    );
  }
  const id = inputId(a.input.id);
  const ideaInit = a.input.idea?.initiative ?? null;
  return (
    head +
    `You take one input at a time, oldest first. This session is for input ${id}; the next one${a.waiting ? ` (${a.waiting} more wait${a.waiting === 1 ? 's' : ''})` : ''} gets a fresh session with only your notes.\n` +
    memory +
    `\n${inputSection(a.input)}` +
    (a.asked.length
      ? `\nYou asked the developer about it before:\n${a.asked.map((x) => `- Q${x.id}: ${x.question}\n  ${x.answer === null ? '(not answered yet: the answer arrives here)' : `Answer: ${x.answer}`}`).join('\n')}\n`
      : '') +
    `\nDecide whether a doc needs to change. Read the docs and the code yourself, in the repositories below; change nothing in them.\n` +
    `\n1. If a doc needs to change, write the brief of a docs task to ${a.briefFile} and start the task:\n` +
    `  callboard writer task ${id} --brief-file ${a.briefFile} --repo <the repository the docs live in> --reader "<a reader and what they want to do>" [--reader ...] ` +
    `[--track <repo>[@rev][:paths] ...] [--initiative <id>] [--title "<one line>"] [--name "<two to four words>"]\n` +
    `   The brief is all the docs task's writer and editor receive: what to change and why, which docs, and what each claim is checked against. ` +
    `Name every reader and their goal (a docs task cannot start without one), and track each repository whose code the docs describe, so the docs are checked against it at a pinned revision. ` +
    `Callboard ${a.input.kind === 'idea' ? `adds the task from idea ${a.input.idea?.id ?? ''}` : 'files an idea labeled docs for it and adds the task from that idea'}, ` +
    `plans it from the docs template, and starts it once it is ready and memory allows, under the rules a delegate with ready follows. ` +
    `Its initiative is ${ideaInit ? `the idea's, ${ideaInit}, unless you name another` : 'the one you name with --initiative, or the only one the workspace has'}. ` +
    `Callboard then follows it to its PR for you; writer status shows where it stands.\n` +
    `2. If nothing needs to change, close the input with the reason, which the developer reads:\n` +
    `  callboard writer close ${id} --because "<why nothing needs to change>"\n` +
    `3. When the decision is the developer's (whether a doc should exist, which readers come first, how the docs are organized, anything your notes do not settle), ask them, then end your turn; the answer arrives here:\n` +
    `  callboard ask --task ${a.ownTask} "<question>" --context "<what it rests on>"\n` +
    `${CONTEXT_LINE}\n` +
    `\nAfter deciding, update your notes with what this input taught you about the docs:\n` +
    memoryCommands() +
    `Then end your turn. Ending it after your decision tells Callboard your notes are up to date, and the session ends.\n` +
    `\nThe workspace's initiatives:\n` +
    (a.initiatives.length ? a.initiatives.map((i) => `- ${i.id} "${i.name}"${i.repos.length ? `: ${i.repos.join(', ')}` : ''}`).join('\n') : '- none active: ask the developer which initiative a docs task belongs to') +
    `\nThe repositories you track for drift:\n` +
    (a.tracked.length ? a.tracked.map((t) => `- ${t.repo} (${t.why})`).join('\n') : '- none yet') +
    `\nDocs tasks you started:\n` +
    (a.started.length ? a.started.map((t) => `- ${t.task} "${t.title}": ${t.stage}`).join('\n') : '- none yet') +
    `\n\n${SPEAKERS}` +
    guard
  );
}

/** One input's state, in a line, for status: "W3 idea I12 "…": tasked callboard.70 (PR #61 open)". */
export function inputLine(i: { id: number; kind: InputKind; status: InputStatus; text: string; idea: string | null; repo: string | null; reason: string | null; task: string | null; stage: string | null; at: string }): string {
  const what = i.kind === 'idea' ? `idea ${i.idea ?? '?'}` : i.kind === 'drift' ? `drift in ${i.repo ?? '?'}` : 'your request';
  const gist = i.kind === 'drift' ? '' : ` "${oneLine(i.text, 70)}"`;
  const state = i.status === 'tasked' ? `started ${i.task}${i.stage ? ` (${i.stage})` : ''}`
    : i.status === 'closed' ? `closed: ${i.reason ?? ''}`
      : i.status === 'failed' ? `failed: ${i.reason ?? ''}. To try again: callboard writer retry ${inputId(i.id)}`
      : i.status === 'dismissed' ? `you dismissed it; it had failed: ${i.reason ?? ''}`
        : i.status === 'working' ? `the writer is on it${i.reason ? `; ${i.reason}` : ''}`
          : `waiting${i.reason ? `: ${i.reason}` : ''}`;
  return `${inputId(i.id)} ${what}${gist}, ${i.at}: ${state}`;
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
