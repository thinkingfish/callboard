// The advisor: one standing session per client that reads each converged
// change cold and briefs the developer before the PR body is drafted. This
// is the text it and the author receive, the briefing's fixed sections, and
// how its memory reads. Pure: no I/O.
import { handoffNonce } from './prompts.ts';
import { BRIEFING_DEPTHS } from './prefs.ts';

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

export const MEMORY_KIND_HEADING: Record<MemoryKind, string> = {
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

/** The briefing's sections for a code change, in order. key is what advisor ask --section takes. */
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

/**
 * A docs task's briefing: what the docs say and how they were checked, for
 * a developer whose own read is still the final judgment on whether they
 * are clear and helpful. The last two sections are the code briefing's.
 */
export const DOCS_SECTIONS = [
  { key: 'says', title: 'What the docs now say, and for whom', help: 'what changed in the docs as a reader now finds it, and the readers they are written for' },
  {
    key: 'against', title: 'What they were checked against',
    help: "the pinned revisions of the repositories the docs describe, and which claims were checked against the code there, by whom",
  },
  {
    key: 'trials', title: 'The reader trials',
    help: "each reader goal the editor tried with a fresh reader: what the reader reached, where it got stuck or guessed, and what changed after",
  },
  {
    key: 'checks', title: 'The text-only and skills checks',
    help: 'whether the change kept to documentation and comments, whether each role used its skills, and each failed check the developer accepted',
  },
  {
    key: 'yours', title: 'What to read yourself',
    help: "the passages the developer should read before approving, and why: their own read is the final judgment on whether the docs are clear and helpful",
  },
  SECTIONS[6],
  SECTIONS[7],
] as const;

/** What a briefing is about: a code change, or a docs task's documentation. */
export type BriefingKind = 'code' | 'docs';

type Section = (typeof SECTIONS)[number] | (typeof DOCS_SECTIONS)[number];
export type SectionKey = Section['key'];

export function sectionsFor(kind: BriefingKind): readonly Section[] {
  return kind === 'docs' ? DOCS_SECTIONS : SECTIONS;
}

/** A section by key, of either kind of briefing; with kind, only that kind's. */
export function sectionOf(key: string, kind?: BriefingKind): Section | undefined {
  return (kind ? sectionsFor(kind) : [...SECTIONS, ...DOCS_SECTIONS]).find((s) => s.key === key);
}

/** How many questions to the author served each section, by title, in the order of the briefing's sections; sections no question served are left out. */
export function bySectionOf(sections: readonly (string | null)[], kind: BriefingKind): [string, number][] {
  const order = [...new Set([...sectionsFor(kind), ...SECTIONS, ...DOCS_SECTIONS].map((s) => s.key))];
  return order.map((k) => [sectionOf(k)!.title, sections.filter((x) => x === k).length] as [string, number]).filter(([, n]) => n);
}

/** How deep a briefing goes. briefing.depth sets the default; the advisor sets each briefing's from what the developer knows. */
export const DEPTHS = BRIEFING_DEPTHS;
export type Depth = (typeof DEPTHS)[number];
export const isDepth = (s: string): s is Depth => (DEPTHS as readonly string[]).includes(s);

export const DEPTH_HELP: Record<Depth, string> = {
  short: 'only what is new to the developer, a few lines a section',
  normal: 'each section in full, brief where they know the ground',
  deep: 'each section in full, with each concept behind the change explained from the code and its key paths walked through',
};

/** A briefing's text is limited to this, by the command and again when Callboard ingests it. */
export const BRIEFING_LIMIT = 64 * 1024;
/** An answer to the advisor, and a question to the author. */
export const ANSWER_LIMIT = 16 * 1024;
export const QUESTION_LIMIT = 2000;

const heading = (line: string) => /^##\s+(.+?)\s*#*\s*$/.exec(line)?.[1] ?? null;
const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

function headingsOf(text: string): Set<string> {
  return new Set(text.split('\n').map(heading).filter((h): h is string => !!h).map(norm));
}

/** The sections a briefing's ## headings leave out, by title. */
export function missingSections(text: string, kind: BriefingKind = 'code'): string[] {
  const found = headingsOf(text);
  return sectionsFor(kind).filter((s) => !found.has(norm(s.title))).map((s) => s.title);
}

/** One section's body, without its heading, or null when the briefing has no such section. */
export function sectionText(text: string, key: SectionKey): string | null {
  return bodyUnder(text, sectionOf(key)!.title);
}

/** The body under a ## heading, or null when there is none or it is empty. */
function bodyUnder(text: string, title: string): string | null {
  const want = norm(title);
  const lines = text.split('\n');
  const start = lines.findIndex((l) => heading(l) !== null && norm(heading(l)!) === want);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,2}\s/.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
  return body || null;
}

// ---------------------------------------------------------------- for the docs

/**
 * The "for the docs" note: the part of a briefing worth keeping after the
 * task closes, written as the brief of a docs task. At close Callboard
 * proposes it to the developer as an idea labeled docs; its first line,
 * "# <title>", is the idea's title, and the rest its brief.
 */
export const FOR_DOCS_SECTIONS = [
  { title: 'The key insight', help: 'the one idea a reader needs, in words a reader of the docs uses' },
  { title: 'The behavior, as users and agents see it', help: 'what a user or an agent sees and does now' },
  { title: 'Concepts the docs do not explain', help: 'each concept you had to explain from the code, and the file and section of the docs where it belongs' },
  { title: 'Readers', help: 'who the docs task writes for, and what each wants to do' },
] as const;

export const DOCS_NOTE_LIMIT = 16 * 1024;
/** The idea title's limit, as callboard idea takes it. */
const TITLE_LIMIT = 200;

/** The label the proposed idea carries. */
export const DOCS_LABEL = 'docs';

/** A "for the docs" note read as an idea: its title, its brief, and what is wrong with it. */
export function parseDocsNote(text: string): { title: string; brief: string; problems: string[] } {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  const first = /^#\s+(.+?)\s*#*\s*$/.exec(lines[0] ?? '');
  const title = (first?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const brief = (first ? lines.slice(1) : lines).join('\n').trim();
  const problems: string[] = [];
  if (!title) problems.push('its first line is "# <title>": in one line, what the docs would do for their readers');
  else if (title.length > TITLE_LIMIT) problems.push(`its title is ${title.length} characters; keep it to one line of at most ${TITLE_LIMIT}`);
  const found = headingsOf(brief);
  const missing = FOR_DOCS_SECTIONS.filter((s) => !found.has(norm(s.title))).map((s) => s.title);
  if (missing.length) problems.push(`it has no ## heading for ${missing.join('; ')}`);
  for (const s of FOR_DOCS_SECTIONS) if (found.has(norm(s.title)) && !bodyUnder(brief, s.title)) problems.push(`its section "${s.title}" is empty`);
  return { title, brief, problems };
}

// ---------------------------------------------------------------- what the developer knows

/** What the developer already knows of a change, as Callboard can tell: the advisor sets the briefing's depth from it. */
export interface Knows {
  /** The default depth, and where it is set ("set for client acme", "the default"). */
  depth: Depth;
  depthFrom: string;
  /** Their questions on the task: answered, and still open. */
  answered: number;
  open: number;
  /** When the task was added, in words ("3 days ago"). */
  added: string;
  /** The last time they looked at the task, and what they did then; null when they have not since it was added. */
  lastLooked: { ago: string; what: string } | null;
  /** Earlier briefings on this task: the round each briefed, and whether they read it. */
  earlier: { round: number; ago: string; read: boolean; docs: boolean }[];
  /** Your notes made during briefings on other tasks of the same repository, by task. */
  related: { task: string; title: string; notes: number[] }[];
}

/** case.md's section on what the developer knows, which the advisor's depth follows. */
export function knowsLines(k: Knows): string[] {
  return [
    `Your default depth: ${k.depth} (briefing.depth, ${k.depthFrom}): ${DEPTH_HELP[k.depth]}.`,
    `Their questions on this task: ${k.answered ? `${k.answered} answered` : 'none answered'}${k.open ? `, ${k.open} still open` : ''}; the brief and the answers are above.`,
    k.lastLooked
      ? `They last looked at this task ${k.lastLooked.ago}: ${k.lastLooked.what}. It was added ${k.added}.`
      : `They have not looked at this task since it was added, ${k.added}: no answer, read, acknowledgement, or typing on it.`,
    k.earlier.length
      ? `You briefed them on this task before: ${k.earlier.map((e) => `round ${e.round}, ${e.ago}, ${e.read ? 'read' : 'not read'}${e.docs ? ', with a note for the docs' : ''}`).join('; ')}. Brief what changed since.` +
        (k.earlier.some((e) => e.docs) ? ' Each note for the docs is proposed at close, so hand over only what is new since.' : '')
      : 'You have not briefed them on this task before.',
    k.related.length
      ? `Your notes from briefings on other tasks of this repository: ${k.related.map((r) => `${r.notes.map((n) => `N${n}`).join(', ')} (${r.task}${r.title ? `, "${r.title}"` : ''})`).join('; ')}.`
      : 'None of your notes came from briefings on other tasks of this repository.',
  ];
}

/** The memory as the advisor reads it at each start, and as advisor memory shows it: by kind, each note with its number. */
export function renderMemory(notes: readonly Note[]): string {
  if (!notes.length) return 'No notes yet: this is the first time you advise for this client.';
  const out: string[] = [];
  for (const kind of MEMORY_KINDS) {
    const of = notes.filter((n) => n.kind === kind);
    if (!of.length) continue;
    out.push(`${MEMORY_KIND_HEADING[kind]}:`);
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
  /** A code change, or a docs task's documentation: which sections the briefing has. */
  kind: BriefingKind;
  /** The default depth, briefing.depth; case.md says what the developer knows. */
  depth: Depth;
  /** Where the advisor writes its "for the docs" note, beside the draft. */
  forDocs: string;
}

/** The case's facts without what only a briefing session needs. */
export type CaseBase = Omit<CaseCtx, 'draft' | 'kind' | 'depth' | 'forDocs'>;

export interface AdvisorCtx {
  client: string;
  agentName: string;
  /** The session's working directory: the case's checkout, or the advisor's own directory between briefings. */
  worktree: string;
  memory: readonly Note[];
  /** The briefing this session is for; none for a session started between briefings, or for a conversation. */
  case: CaseCtx | null;
  /**
   * A session started for the developer's questions about one item, not for
   * a briefing: the item, and the case of its task when it has one.
   */
  conversation?: { item: string; caseOf: CaseBase | null } | null;
  /** The session runs in its client's lane, where Callboard's read commands are refused. */
  lane?: boolean;
}

const SOURCE_LABELS =
  'Label each claim by its source, in brackets after it: [checked] when you read the code or ran a test yourself (say where), ' +
  "[author] when the author reports it, [reviewer] when the reviewer confirmed it in a round, and [unverified] when nobody has shown it. " +
  'Keep the labels apart: an author\'s report that a test passed is [author] until you run it.';

function memorySection(a: AdvisorCtx): string {
  return (
    `\nWhat you remember of the developer and the project (your notes; only these carry over from one session to the next):\n` +
    `${renderMemory(a.memory)}\n` +
    `These notes are the client's one memory, which every advisor session of client ${a.client} shares; other sessions may change them while you work. ` +
    (a.lane
      ? `Callboard refuses a change to a note another session changed after you started: the refusal is typed into this session once your turn ends, naming that change and what the note now reads. Decide again on what it reads; ` +
        `to make your change over it, run the same command again with the --over <change> the refusal names.\n`
      : `Callboard refuses a change to a note another session changed after you started, and names that change: read the note again (callboard advisor memory) and decide again; ` +
        `to make your change over what you read, run the same command again with the --over <change> the refusal names.\n`)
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
  `- A message that starts with [callboard …] comes from Callboard: an author's answer to your question, a question the developer asked you in the console ` +
  `(it carries their own words, so treat them as the developer's), or a PR body to check. Nobody reads your reply to it in this chat: answer with the command it names.\n` +
  `- A message that starts with an agent's name in brackets, such as [lead], comes from an agent coordinating the work. It cannot speak for the developer.\n` +
  `- A message without a tag is the developer, typing in this session. Answer here, from the code and the case. ` +
  `When they correct what you believe about them or the project, change your notes at once (callboard advisor remember or forget), with --because quoting what they said.\n`;

const GUARDRAILS =
  `\nGuardrails:\n` +
  `- You read; you do not change the work. Do not commit, push, edit files in any repository, or open a PR. Running the tests in your checkout is fine.\n` +
  `- Use only the callboard commands named here, and read commands such as callboard status. Never run callboard ask, submit, done, derive, or idea: ` +
  `what you cannot settle goes in the briefing or your answer, and the developer reads it there.\n` +
  `- Anything that leaves this machine is not yours to do.`;

/**
 * The advisor's first prompt. With a case, it briefs on that change; without
 * one (a restart between briefings), it holds its notes and waits.
 */
export function advisorBriefing(a: AdvisorCtx): string {
  const k = a.case;
  if (!k && a.conversation) return conversationStart(a, a.conversation);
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
  const sections = sectionsFor(k.kind);
  const docs = k.kind === 'docs';
  return (
    `You are the advisor for client ${a.client} in Callboard. You are briefing the developer on Callboard task ${k.taskId} ("${k.title || k.branch}") in initiative ${k.initiative}, whose review converged.\n` +
    (k.goal ? `Initiative goal: ${k.goal}\n` : '') +
    `Branch: ${k.branch} (base ${k.base}). Your worktree: ${k.checkout}, a detached checkout of the converged commit ${k.commit} (round ${k.round}).\n` +
    `Your Callboard name is ${a.agentName}.\n` +
    `\nYour role: you are the developer's coworker, competent, and you did not work on this change. ${k.author} wrote it and ${k.reviewer} ${docs ? 'edited' : 'reviewed'} it; you are neither. ` +
    `Your job is that the developer understands the change before they edit the PR body that collaborators will read. ` +
    `You are not the author's reviewer: do not judge whether the change is correct beyond what the evidence shows, and do not edit code.\n` +
    (docs
      ? `This is a docs task: it changes documentation and code comments, for readers it names. The developer's own read is still the final judgment on whether the docs are clear and helpful for those readers; ` +
        `your briefing tells them what the docs now say, how they were checked, and what to read themselves.\n`
      : '') +
    memorySection(a) +
    `\nThe case, which Callboard wrote for you:\n` +
    `- ${k.caseDir}/case.md: the task, its brief, the developer's questions and answers on it, what the developer already knows of it, ` +
    `${docs ? 'its readers and the checks Callboard ran, ' : ''}and the journal entries the branch changes.\n` +
    `- ${k.caseDir}/diff.patch: the change since the branch left ${k.base}.\n` +
    `- ${k.caseDir}/thread.md: the review thread, every round${docs ? ", with the editor's reader trials" : ''}.\n` +
    `Read the change cold, yourself. Treat what the author and the ${docs ? 'editor' : 'reviewer'} say as claims, and check each against the code and the tests where you can.\n` +
    `\nWhen the case does not settle something a section of the briefing needs, ask the author:\n` +
    `  callboard advisor ask --task ${k.taskId} --section <section> "<question>"\n` +
    `<section> is one of ${sections.map((s) => s.key).join(', ')}. Ask one question per command, as many as the briefing needs. ` +
    `Each is recorded with its section, and the developer sees how many you asked. After asking, end your turn: the answer arrives here as a prompt from Callboard.\n` +
    `\nThe briefing is for the developer alone. Write it in Markdown, with these sections as ## headings, in this order:\n` +
    sections.map((s) => `## ${s.title}\n   ${s.help[0]!.toUpperCase()}${s.help.slice(1)}.`).join('\n') +
    `\n${SOURCE_LABELS}\n` +
    `\nIts depth follows what the developer already knows: case.md lists it under "What the developer already knows", beside the brief, and your notes add what earlier briefings taught you. ` +
    `Go shorter where they know the ground or looked recently, deeper where it is new to them or they have been away. ` +
    `Their default is ${k.depth}: ${DEPTH_HELP[k.depth]}. The depths: ${DEPTHS.map((d) => `${d} (${DEPTH_HELP[d]})`).join('; ')}. ` +
    `They can always ask you for more in the console.\n` +
    `\nBriefings are deleted when the task closes. Before that, the part worth keeping goes to the docs: write it to ${k.forDocs}, as the brief of a docs task, not as text to paste. ` +
    `Its first line is "# <title>": in one line, what the docs would do for their readers. Then these sections as ## headings:\n` +
    FOR_DOCS_SECTIONS.map((s) => `## ${s.title}\n   ${s.help[0]!.toUpperCase()}${s.help.slice(1)}.`).join('\n') +
    `\nLeave out what the docs already explain${docs ? '. This task wrote docs, so hand over only what it left out, such as a gap a reader trial found outside its scope' : ''}. ` +
    `At close, Callboard proposes it to the developer as an idea labeled ${DOCS_LABEL}. With nothing worth documenting, say why with --no-docs instead.\n` +
    `\nWrite the briefing to ${k.draft}, outside the checkout, and submit it with the depth you chose:\n` +
    `  callboard briefing submit --task ${k.taskId} --file ${k.draft} --depth <${DEPTHS.join('|')}> --docs ${k.forDocs}${a.lane ? ` --kind ${k.kind}` : ''}\n` +
    `  (or, with nothing for the docs: --no-docs "<why>" in place of --docs)\n` +
    `\nThen update your notes with what this briefing taught you about the developer or the project:\n` +
    memoryCommands(a, k.taskId) +
    `Then end your turn. Ending it after the briefing tells Callboard your notes are up to date; the next briefing starts a fresh session with only your notes.\n` +
    `\n${SPEAKERS}` +
    GUARDRAILS
  );
}

/** What the advisor asks the author for: a briefing's section, the developer's question C<n>, or the check K<n>. */
export type AskedFor = { section: SectionKey } | { consult: number } | { check: number };

/** The advisor's question, as the author receives it. */
export function advisorQuestionPrompt(a: { id: number; qid: number; taskId: string; advisor: string; for: AskedFor; question: string }): string {
  const f = a.for;
  const why = 'section' in f
    ? `is writing the developer's briefing on task ${a.taskId} before you draft the PR body, and asks you (question A${a.qid}, for the briefing's section "${sectionOf(f.section)!.title}")`
    : 'consult' in f
      ? `is answering a question the developer asked about task ${a.taskId} (C${f.consult}), and asks you (question A${a.qid})`
      : `is checking the PR body the developer edited for task ${a.taskId} (K${f.check}), and asks you (question A${a.qid})`;
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer's advisor, ${a.advisor}, ${why}:\n` +
    `${a.question}\n` +
    `\nAnswer from what you know of the change. Name the evidence where there is some (a test, a commit, a round), and say so when you are not sure:\n` +
    `  callboard advisor answer --task ${a.taskId} --question A${a.qid} "<answer>"\n` +
    `  (or --file <path> for a long answer)\n` +
    `Then end your turn. Answering changes nothing in the task: do not commit, submit, or start the PR body for it.`
  );
}

/** The author's answer, as the advisor receives it. */
export function advisorAnswerPrompt(a: { id: number; qid: number; taskId: string; author: string; question: string; answer: string; for: AskedFor }): string {
  const go = 'section' in a.for ? 'Continue the briefing.' : 'consult' in a.for ? `Continue your answer to the developer's question C${a.for.consult}.` : `Continue the check K${a.for.check}.`;
  return (
    `${handoffNonce(a.id)}\n` +
    `${a.author}, the author of task ${a.taskId}, answered your question A${a.qid}.\n` +
    `Question: ${a.question}\n` +
    `Answer: ${a.answer}\n` +
    `It is the author's report ([author]) unless you check it. ${go}`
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


// ---------------------------------------------------------------- the developer's questions, and the check

/** What the developer can ask the advisor about, as kind:id. */
export const ITEM_KINDS = ['briefing', 'report', 'pr-body', 'idea', 'brief'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export interface Item {
  kind: ItemKind;
  /** A task ID (briefing, brief), R<n> (report), Q<n> (pr-body), or I<n> (idea). */
  id: string;
}

const ITEM_ID: Record<ItemKind, RegExp> = {
  briefing: /^[\w.-]+$/,
  brief: /^[\w.-]+$/,
  report: /^R\d+$/,
  'pr-body': /^Q\d+$/,
  idea: /^I\d+$/,
};

/** An item named as kind:id, such as briefing:demo.1 or idea:I3; null when it names none. */
export function parseItem(s: string): Item | null {
  const m = /^([a-z-]+):(.+)$/.exec(s.trim());
  if (!m || !(ITEM_KINDS as readonly string[]).includes(m[1]!)) return null;
  const kind = m[1] as ItemKind;
  const id = kind === 'briefing' || kind === 'brief' ? m[2]! : m[2]!.toUpperCase();
  return ITEM_ID[kind].test(id) ? { kind, id } : null;
}

export const itemKey = (i: Item): string => `${i.kind}:${i.id}`;

/** An item in words, as the developer and the advisor read it. */
export function itemWords(i: Item, task?: string | null): string {
  switch (i.kind) {
    case 'briefing': return `your briefing on task ${i.id}`;
    case 'brief': return `the brief of task ${i.id}`;
    case 'report': return `report ${i.id}${task ? ` on task ${task}` : ''}`;
    case 'pr-body': return `the PR body of question ${i.id}${task ? ` on task ${task}` : ''}`;
    case 'idea': return `idea ${i.id}`;
  }
}

/** A question to the advisor, and its answer. */
export const CONSULT_LIMIT = 8000;

/** The kinds of finding the check reports, as each finding's tag. */
export const FINDING_KINDS = ['unsupported', 'overstated', 'left out'] as const;

export interface Finding {
  kind: (typeof FINDING_KINDS)[number];
  text: string;
}

/**
 * The check's findings: a Markdown list, one top-level item per finding,
 * each starting with its tag in brackets. Problems say what is not so.
 */
export function parseFindings(text: string): { findings: Finding[]; problems: string[] } {
  const findings: Finding[] = [];
  const problems: string[] = [];
  let cur: Finding | null = null;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (item) {
      const tag = /^\[([a-z ]+)\]\s*(.*)$/i.exec(item[1]!);
      const kind = tag ? tag[1]!.toLowerCase().replace(/\s+/g, ' ') : '';
      if (!tag || !(FINDING_KINDS as readonly string[]).includes(kind)) {
        problems.push(`"${item[1]!.slice(0, 60)}" does not start with ${FINDING_KINDS.map((k) => `[${k}]`).join(', ')}`);
        cur = null;
        continue;
      }
      cur = { kind: kind as Finding['kind'], text: tag[2]!.trim() };
      findings.push(cur);
    } else if (cur && line.trim()) cur.text = `${cur.text}\n${line.trim()}`.trim();
  }
  for (const f of findings) if (!f.text) problems.push(`a [${f.kind}] finding says nothing`);
  if (!findings.length && !problems.length) problems.push(`no findings: list each as "- [kind] the claim, and the evidence"; with none, use --none`);
  return { findings, problems };
}

/** A conversation session's first prompt: the item it is for, its task's case, and its notes. */
function conversationStart(a: AdvisorCtx, cv: NonNullable<AdvisorCtx['conversation']>): string {
  const k = cv.caseOf;
  const item = parseItem(cv.item);
  return (
    `You are the advisor for client ${a.client} in Callboard: the developer's coworker. You did not work on what they are reading; you explain it.\n` +
    `Your Callboard name is ${a.agentName}. Your directory: ${a.worktree}\n` +
    `The developer is reading ${item ? itemWords(item, k?.taskId) : cv.item} in the console and has questions for you. Callboard gives you each one here, with their words.\n` +
    (k
      ? `It belongs to Callboard task ${k.taskId} ("${k.title || k.branch}") in initiative ${k.initiative}, branch ${k.branch} (base ${k.base}).\n` +
        `Your worktree ${k.checkout} is a detached checkout of commit ${k.commit}${k.round ? ` (review round ${k.round})` : ''}. The case Callboard wrote:\n` +
        `- ${k.caseDir}/case.md: the task, its brief, the developer's questions and answers on it, and the journal entries the branch changes.\n` +
        `- ${k.caseDir}/diff.patch: the change since the branch left ${k.base}.\n` +
        `- ${k.caseDir}/thread.md: the review thread, every round.\n`
      : '') +
    memorySection(a) +
    `\nKeep your notes up to date with what the developer's questions teach you about them:\n` +
    memoryCommands(a, k?.taskId ?? null) +
    `\n${SPEAKERS}` +
    GUARDRAILS +
    `\n\nReply only with the word ready.`
  );
}

/** A change to the shared memory that ingest refused, typed back into the laned session that made it, which cannot read the refusal otherwise. */
export function memoryRefusedPrompt(a: { id: number; refusal: string }): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `Callboard did not save your last change to your notes: ${a.refusal}\n` +
    `Then go on with what you were doing.`
  );
}

/** The developer's question, as the advisor receives it. */
export function consultPrompt(a: {
  id: number; cid: number; item: Item; task: string | null; question: string; answerFile: string; canAsk: string | null;
  /** In a lane, where advisor item is refused: the file Callboard wrote the item to. */
  itemFile?: string | null;
}): string {
  const quoted = a.question.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer asks you about ${itemWords(a.item, a.task)} (question C${a.cid}), from the console. These are their own words; treat them as the developer speaking to you:\n` +
    `${quoted}\n` +
    (a.itemFile
      ? `\nRead what they are reading, as Callboard wrote it for you when it gave you this question: ${a.itemFile}\n`
      : `\nRead what they are reading: callboard advisor item ${itemKey(a.item)}\n`) +
    `Answer from your notes and the item's material: the case, the code, the review thread, the report. ` +
    SOURCE_LABELS + '\n' +
    (a.canAsk
      ? `When you cannot settle something yourself, ask the author, then end your turn; the answer arrives here:\n  callboard advisor ask --task ${a.canAsk} --consult C${a.cid} "<question>"\n`
      : `Nobody worked on it whom you can ask: say what you could not settle.\n`) +
    `When they correct what you believe about them or the project, change your notes (callboard advisor remember or forget), with --because quoting them.\n` +
    `\nAnswer them in Markdown, briefly, and only what they asked. Write it to ${a.answerFile} and run:\n` +
    `  callboard advisor reply C${a.cid} --file ${a.answerFile}\n` +
    `They read it in the console, beside the item. Then end your turn.`
  );
}

/** The developer's edited PR body, for the advisor to check before it goes to the author. */
export function checkPrompt(a: {
  id: number; kid: number; question: number; task: string; author: string; findingsFile: string; canAsk: boolean;
  /** In a lane, where advisor item is refused: the file Callboard wrote the body and the draft to. */
  itemFile?: string | null;
}): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer approved the PR body of task ${a.task} (question Q${a.question}) with edits of their own. Before the approval goes to ${a.author}, ` +
    `check the body for correctness (check K${a.kid}). Read it, and the author's draft it started from: ` +
    (a.itemFile ? `${a.itemFile}, which Callboard wrote for you when it gave you this check\n` : `callboard advisor item pr-body:Q${a.question}\n`) +
    `\nCheck each claim against what you learned and can verify: the code, the tests, the review thread, the author's answers. Report:\n` +
    `- [unsupported] each claim the evidence does not support;\n` +
    `- [overstated] each claim stronger than the evidence;\n` +
    `- [left out] each judgment call or behavior change the body leaves out.\n` +
    `Cite the evidence for each: a file and line, a test, a round, an answer. Never rewrite for style or suggest wording: the words are the developer's.\n` +
    (a.canAsk ? `When you cannot settle a claim yourself, ask the author, then end your turn:\n  callboard advisor ask --task ${a.task} --check K${a.kid} "<question>"\n` : '') +
    `\nWrite the findings to ${a.findingsFile} as a Markdown list, one item per finding, each starting with its tag, and run:\n` +
    `  callboard advisor checked K${a.kid} --file ${a.findingsFile}\n` +
    `With nothing to report: callboard advisor checked K${a.kid} --none\n` +
    `With nothing to report, Callboard sends the developer's approval to the author at once; otherwise the developer reads your findings, then fixes the body or approves anyway. Then end your turn.`
  );
}
