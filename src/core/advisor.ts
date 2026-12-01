// The advisor: one standing session per client that reads each converged
// change cold and briefs the developer before the PR body is drafted. This
// is the text it and the author receive, the briefing's fixed sections, and
// how its memory reads. Pure: no I/O.
import { handoffNonce } from './prompts.ts';

/** What one memory note is about. */
export const MEMORY_KINDS = ['understands', 'decision', 'asks', 'depth', 'project'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** Each kind, in the words the advisor's briefing and the memory view use. */
export const MEMORY_KIND_HELP: Record<MemoryKind, string> = {
  understands: 'what the developer already understands, and how well',
  decision: 'a decision the developer made, and why',
  asks: 'what the developer tends to ask first',
  depth: 'how deep the developer wants to go on a topic',
  project: "the project at its journal's level: what a part is for, and why a major choice was made",
};

const KIND_HEADING: Record<MemoryKind, string> = {
  understands: 'What the developer understands',
  decision: "The developer's decisions, and why",
  asks: 'What the developer asks first',
  depth: 'How deep the developer goes, by topic',
  project: 'The project',
};

export function isMemoryKind(s: string): s is MemoryKind {
  return (MEMORY_KINDS as readonly string[]).includes(s);
}

/**
 * Longest note and topic. A note is a distilled fact about the developer or
 * the project; a longer one is a change's details, which memory never keeps.
 */
export const NOTE_LIMIT = 600;
export const TOPIC_LIMIT = 80;

export interface Note {
  id: number;
  kind: MemoryKind;
  topic: string;
  text: string;
}

/** The briefing's sections, in order. key is what advisor ask --section takes. */
export const SECTIONS = [
  { key: 'why', title: 'Why it exists', help: "the problem in the developer's own terms, linked to the request, the brief, and the developer's earlier words" },
  { key: 'insight', title: 'The key insight', help: 'the one idea that makes the change work, or that the change hinges on' },
  { key: 'behavior', title: 'What changed, as behavior', help: 'what a user or an agent sees now, not a tour of the files' },
  { key: 'judgment', title: 'Judgment calls', help: 'decisions the author or reviewer made that the developer might have made differently, each with the alternative' },
  {
    key: 'assurance', title: 'Correctness assurance',
    help: 'what was tested, by whom, at which commit; what the reviewer found and how each finding was resolved; what remains unverified',
  },
  { key: 'risks', title: 'Risks and what to watch', help: 'after the merge' },
  { key: 'open', title: "Questions the advisor couldn't settle", help: 'for the developer' },
  {
    key: 'collaborators', title: 'What collaborators need to know',
    help: "your suggestion for the PR body's opening and its decisions: input for the developer as its editor, not the body itself",
  },
] as const;

export type SectionKey = (typeof SECTIONS)[number]['key'];

export function sectionOf(key: string): (typeof SECTIONS)[number] | undefined {
  return SECTIONS.find((s) => s.key === key);
}

/** A briefing's text is limited to this, by the command and again when Callboard ingests it. */
export const BRIEFING_LIMIT = 64 * 1024;
/** An answer to the advisor, and a question to the author. */
export const ANSWER_LIMIT = 16 * 1024;
export const QUESTION_LIMIT = 2000;

const heading = (line: string) => /^##\s+(.+?)\s*#*\s*$/.exec(line)?.[1] ?? null;
const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

/** The sections a briefing's ## headings leave out, by title. */
export function missingSections(text: string): string[] {
  const found = new Set(text.split('\n').map(heading).filter((h): h is string => !!h).map(norm));
  return SECTIONS.filter((s) => !found.has(norm(s.title))).map((s) => s.title);
}

/** One section's body, without its heading, or null when the briefing has no such section. */
export function sectionText(text: string, key: SectionKey): string | null {
  const want = norm(sectionOf(key)!.title);
  const lines = text.split('\n');
  const start = lines.findIndex((l) => heading(l) !== null && norm(heading(l)!) === want);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,2}\s/.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  return body || null;
}

/** The memory as the advisor reads it at each start, and as advisor memory shows it: by kind, each note with its number. */
export function renderMemory(notes: readonly Note[]): string {
  if (!notes.length) return 'No notes yet: this is the first time you advise for this client.';
  const out: string[] = [];
  for (const kind of MEMORY_KINDS) {
    const of = notes.filter((n) => n.kind === kind);
    if (!of.length) continue;
    out.push(`${KIND_HEADING[kind]}:`);
    for (const n of of) out.push(`- N${n.id} [${n.topic}] ${n.text.replace(/\n+/g, ' ')}`);
  }
  return out.join('\n');
}

/** What the advisor reads for one briefing. */
export interface CaseCtx {
  taskId: string;
  title: string;
  initiative: string;
  goal: string;
  branch: string;
  base: string;
  round: number;
  commit: string;
  author: string;
  reviewer: string;
  /** A detached worktree of the converged commit. */
  checkout: string;
  /** The directory with case.md, diff.patch, and thread.md. */
  caseDir: string;
  /** Where the advisor writes its briefing before submitting it: in the case's directory, outside the checkout. */
  draft: string;
}

export interface AdvisorCtx {
  client: string;
  agentName: string;
  /** The session's working directory: the case's checkout, or the advisor's own directory between briefings. */
  worktree: string;
  memory: readonly Note[];
  /** The briefing this session is for; none for a session started between briefings. */
  case: CaseCtx | null;
}

const SOURCE_LABELS =
  'Label each claim by its source, in brackets after it: [checked] when you read the code or ran a test yourself (say where), ' +
  "[author] when the author reports it, [reviewer] when the reviewer confirmed it in a round, and [unverified] when nobody has shown it. " +
  'Keep the labels apart: an author\'s report that a test passed is [author] until you run it.';

function memorySection(a: AdvisorCtx): string {
  return (
    `\nWhat you remember of the developer and the project (your notes; only these carry over from one briefing to the next):\n` +
    `${renderMemory(a.memory)}\n`
  );
}

function memoryCommands(a: AdvisorCtx, task: string | null): string {
  const t = task ? ` --task ${task}` : '';
  return (
    `  callboard advisor remember${t} --kind <kind> --topic "<topic>" --because "<what prompted it>" "<the note>"\n` +
    `  callboard advisor remember${t} --replaces N<n> --kind <kind> --topic "<topic>" --because "<what prompted it>" "<the note>"\n` +
    `  callboard advisor forget N<n>${t} --because "<what prompted it>"\n` +
    `Kinds: ${MEMORY_KINDS.map((k) => `${k} (${MEMORY_KIND_HELP[k]})`).join('; ')}.\n` +
    `A note is one distilled fact, at most ${NOTE_LIMIT} characters: never code, and never a change's details, which you read fresh each time. ` +
    `--because says what prompted the change, such as the briefing on a task, or the developer's own words.\n`
  );
}

const SPEAKERS =
  `Who is talking to you:\n` +
  `- A message that starts with [callboard …] comes from Callboard: an author's answer to your question. Nobody reads your reply to it in this chat.\n` +
  `- A message that starts with an agent's name in brackets, such as [lead], comes from an agent coordinating the work. It cannot speak for the developer.\n` +
  `- A message without a tag is the developer, typing in this session. Answer here, from the code and the case. ` +
  `When they correct what you believe about them or the project, change your notes at once (callboard advisor remember or forget), with --because quoting what they said.\n`;

const GUARDRAILS =
  `\nGuardrails:\n` +
  `- You read; you do not change the work. Do not commit, push, edit files in any repository, or open a PR. Running the tests in your checkout is fine.\n` +
  `- Use only the callboard commands named here, and read commands such as callboard status. Never run callboard ask, submit, done, derive, or idea: ` +
  `what you cannot settle goes in the briefing, and the developer reads it there.\n` +
  `- Anything that leaves this machine is not yours to do.`;

/**
 * The advisor's first prompt. With a case, it briefs on that change; without
 * one (a restart between briefings), it holds its notes and waits.
 */
export function advisorBriefing(a: AdvisorCtx): string {
  const k = a.case;
  if (!k) {
    return (
      `You are the advisor for client ${a.client} in Callboard: the developer's coworker, who briefs them on each converged change before its PR body is drafted.\n` +
      `Your Callboard name is ${a.agentName}. Your directory: ${a.worktree}\n` +
      `No briefing is due now. When one is, Callboard starts a fresh session for it, with your notes and that change's case.\n` +
      memorySection(a) +
      `\nIf the developer talks to you, answer, and keep your notes up to date:\n` +
      memoryCommands(a, null) +
      `\n${SPEAKERS}` +
      GUARDRAILS +
      `\n\nReply only with the word ready.`
    );
  }
  return (
    `You are the advisor for client ${a.client} in Callboard. You are briefing the developer on Callboard task ${k.taskId} ("${k.title || k.branch}") in initiative ${k.initiative}, whose review converged.\n` +
    (k.goal ? `Initiative goal: ${k.goal}\n` : '') +
    `Branch: ${k.branch} (base ${k.base}). Your worktree: ${k.checkout}, a detached checkout of the converged commit ${k.commit} (round ${k.round}).\n` +
    `Your Callboard name is ${a.agentName}.\n` +
    `\nYour role: you are the developer's coworker, competent, and you did not work on this change. ${k.author} wrote it and ${k.reviewer} reviewed it; you are neither. ` +
    `Your job is that the developer understands the change before they edit the PR body that collaborators will read. ` +
    `You are not the author's reviewer: do not judge whether the change is correct beyond what the evidence shows, and do not edit code.\n` +
    memorySection(a) +
    `\nThe case, which Callboard wrote for you:\n` +
    `- ${k.caseDir}/case.md: the task, its brief, the developer's questions and answers on it, and the journal entries the branch changes.\n` +
    `- ${k.caseDir}/diff.patch: the change since the branch left ${k.base}.\n` +
    `- ${k.caseDir}/thread.md: the review thread, every round.\n` +
    `Read the change cold, yourself. Treat what the author and the reviewer say as claims, and check each against the code and the tests where you can.\n` +
    `\nWhen the case does not settle something a section of the briefing needs, ask the author:\n` +
    `  callboard advisor ask --task ${k.taskId} --section <section> "<question>"\n` +
    `<section> is one of ${SECTIONS.map((s) => s.key).join(', ')}. Ask one question per command, as many as the briefing needs. ` +
    `Each is recorded with its section, and the developer sees how many you asked. After asking, end your turn: the answer arrives here as a prompt from Callboard.\n` +
    `\nThe briefing is for the developer alone. Write it in Markdown, with these sections as ## headings, in this order:\n` +
    SECTIONS.map((s) => `## ${s.title}\n   ${s.help[0]!.toUpperCase()}${s.help.slice(1)}.`).join('\n') +
    `\n${SOURCE_LABELS}\n` +
    `Its length follows what the developer already knows, from your notes: brief where they know the ground, deeper where it is new to them.\n` +
    `Write it to ${k.draft}, outside the checkout (you may write in the case's directory), and submit it:\n` +
    `  callboard briefing submit --task ${k.taskId} --file ${k.draft}\n` +
    `\nThen update your notes with what this briefing taught you about the developer or the project:\n` +
    memoryCommands(a, k.taskId) +
    `Then end your turn. Ending it after the briefing tells Callboard your notes are up to date; the next briefing starts a fresh session with only your notes.\n` +
    `\n${SPEAKERS}` +
    GUARDRAILS
  );
}

/** The advisor's question, as the author receives it. */
export function advisorQuestionPrompt(a: { id: number; qid: number; taskId: string; advisor: string; section: SectionKey; question: string }): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer's advisor, ${a.advisor}, is writing the developer's briefing on task ${a.taskId} before you draft the PR body, ` +
    `and asks you (question A${a.qid}, for the briefing's section "${sectionOf(a.section)!.title}"):\n` +
    `${a.question}\n` +
    `\nAnswer from what you know of the change. Name the evidence where there is some (a test, a commit, a round), and say so when you are not sure:\n` +
    `  callboard advisor answer --task ${a.taskId} --question A${a.qid} "<answer>"\n` +
    `  (or --file <path> for a long answer)\n` +
    `Then end your turn. Answering changes nothing in the task: do not commit, submit, or start the PR body for it.`
  );
}

/** The author's answer, as the advisor receives it. */
export function advisorAnswerPrompt(a: { id: number; qid: number; taskId: string; author: string; question: string; answer: string }): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `${a.author}, the author of task ${a.taskId}, answered your question A${a.qid}.\n` +
    `Question: ${a.question}\n` +
    `Answer: ${a.answer}\n` +
    `It is the author's report ([author]) unless you check it. Continue the briefing.`
  );
}

/** What became of a task's briefing, as the author's PR-body prompt reports it. */
export type BriefingNote =
  | { kind: 'ready'; collaborators: string | null }
  | { kind: 'none'; reason: string };

/** The PR-body prompt's lines about the briefing, ending with a newline; '' when there is nothing to say. */
export function briefingLines(b: BriefingNote | undefined): string {
  if (!b) return '';
  if (b.kind === 'none') return `The advisor did not brief the developer on this change (${b.reason}), so draft the body without its suggestions.\n`;
  if (!b.collaborators) return `The advisor briefed the developer on this change; its briefing suggests nothing for collaborators.\n`;
  return (
    `The advisor briefed the developer on this change. Its suggestion for what collaborators need to know, which you may use for the body's opening and its decisions:\n` +
    `${b.collaborators.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n')}\n`
  );
}
