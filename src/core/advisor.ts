// The advisor: a workspace's pool of sessions that read each converged change
// cold and tell the developer only where they disagree and the bigger
// picture, while the author writes the PR's text, and its memory-maker, the one session that writes the workspace's memory from the
// advisors' proposals. This is the text they and the author receive, the
// briefing's fixed sections, and how the memory and the proposals read.
// Pure: no I/O.
import { isStackPoint, ADDS, DESIGN, DIAGRAM, ENTRY, LABEL, OVERVIEW_WORDS, PURPOSE, SVG_LIMIT } from './overview.ts';
import { handoffNonce } from './prompts.ts';
import { listItems, SETTLE_FORM } from './points.ts';
import { words } from './prose.ts';
import { bodyUnder, headingList, headingsOf, norm, outline, spanOf } from './sections.ts';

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
  /** developer: the note rests on the developer's own words, which only their word changes. */
  source?: 'advisor' | 'developer';
}

/** The most words a briefing holds, its headings counted: briefing submit refuses more. A longer case is made when the developer asks. */
export const BRIEFING_WORDS = 250;

/**
 * A briefing's sections, each there only when the advisor has something to
 * put in it: an opinion of its own, and what the change means beyond its PR.
 * What the change does, and what the developer must decide, is the PR's own
 * text, which the author writes.
 */
export const SECTIONS = [
  {
    key: 'disagree', title: 'Where I disagree',
    help: 'with the author, with the reviewer, or a risk that neither names. A doubt with evidence belongs here, however small it is. ' +
      'A Markdown list, one point an item: the author answers each. Each item opens with the claim, in one sentence, then gives the evidence: a file and line, a round, a test',
  },
  {
    key: 'bigger', title: 'The bigger picture',
    help: 'what the change means beyond this PR, when the developer would not see it from the PR: the open tasks it helps, blocks, or duplicates (case.md lists them), a direction it commits the project to, a decision of theirs it goes against',
  },
] as const;

/** What a briefing with neither section says. Callboard writes it, so it cannot grow. */
export const NOTHING_TO_ADD = 'The advisor read the change, its brief, and its review, and has nothing to add.';

/**
 * The sections of briefings written before those above, newest structure
 * first, read only from storage: a briefing stored with them still shows,
 * posts, and counts, and a question the advisor asked under one of their
 * keys still names it. audience is one or more "If you …" headings.
 */
export const STORED_SECTIONS = [
  { key: 'summary', title: 'Summary' },
  { key: 'tldr', title: 'TL;DR' },
  { key: 'why', title: 'Why it exists' },
  { key: 'insight', title: 'The key insight' },
  { key: 'audience', title: 'If you …' },
  { key: 'actions', title: 'Action Items' },
  { key: 'validation', title: 'Addendum: validation (optional)' },
  { key: 'behavior', title: 'What changed, as behavior' },
  { key: 'judgment', title: 'Judgment calls' },
  { key: 'assurance', title: 'Correctness assurance' },
  { key: 'risks', title: 'Risks and what to watch' },
  { key: 'open', title: "Questions the advisor couldn't settle" },
  { key: 'collaborators', title: 'What collaborators need to know' },
  { key: 'says', title: 'What the docs now say, and for whom' },
  { key: 'against', title: 'What they were checked against' },
  { key: 'trials', title: 'The reader trials' },
  { key: 'checks', title: 'The text-only and skills checks' },
  { key: 'yours', title: 'What to read yourself' },
] as const;

/** What a briefing is about: a code change, or a docs task's documentation. */
export type BriefingKind = 'code' | 'docs';

export type StoredSectionKey = (typeof SECTIONS)[number]['key'] | (typeof STORED_SECTIONS)[number]['key'];

/** Every section, now and as stored, each key once. */
const ALL_SECTIONS: readonly { key: StoredSectionKey; title: string }[] = [...SECTIONS, ...STORED_SECTIONS];

/** The title of any section a stored briefing or question names, new or old. */
export function sectionTitle(key: string): string | undefined {
  return ALL_SECTIONS.find((s) => s.key === key)?.title;
}

/** How many questions to the author served each section, by title; sections no question served are left out. The advisor's questions name none now: stored ones do. */
export function bySectionOf(sections: readonly (string | null)[]): [string, number][] {
  return ALL_SECTIONS.map((s) => [s.title, sections.filter((x) => x === s.key).length] as [string, number]).filter(([, n]) => n);
}

/** case.md's section on the readers the task declares; none when it declares none. */
export function readersLines(readers: readonly string[]): string[] {
  return readers.length ? ['## Readers', '', 'The task declares these readers:', '', ...readers.map((r) => `- ${r}`), ''] : [];
}

/** Another open task of the same repository and workspace, for the bigger picture. */
export interface OpenTask {
  id: string;
  title: string;
  branch: string;
  /** How it stands, in a word or two: "in review", "queued". */
  state: string;
}

/** case.md's section on the other open tasks of the repository. */
export function openTasksLines(tasks: readonly OpenTask[]): string[] {
  return [
    '## Other open tasks in this repository', '',
    ...(tasks.length ? tasks.map((t) => `- ${t.id}${t.title ? ` "${t.title}"` : ''}, branch ${t.branch}: ${t.state}`) : ['None.']), '',
  ];
}

/** A briefing's text is limited to this, by the command and again when Callboard ingests it. */
export const BRIEFING_LIMIT = 64 * 1024;
/** An answer to the advisor, and a question to the author. */
export const ANSWER_LIMIT = 16 * 1024;
export const QUESTION_LIMIT = 2000;

const isAudience = (h: string) => /^if you\b/.test(norm(h));

/** A section's body that says there is nothing in it. */
const SAYS_NOTHING = /^[\s*_>-]*(?:none|n\/a|nothing(?: to (?:add|report|say|flag))?|no (?:disagreements?|concerns?|objections?|bigger picture))[.\s*_]*$/i;

/** The form a briefing has, as the prompt's reader is told it when a submission is refused. */
export const BRIEFING_FORM = `A briefing has at most two sections, "## ${SECTIONS[0].title}" and "## ${SECTIONS[1].title}", each only when you have something to put in it, in at most ${BRIEFING_WORDS} words. ` +
  'With neither: callboard briefing submit --task <task> --nothing';

/** What a briefing breaks of its form, each as a sentence that says what to do; none when it may be stored. */
export function briefingProblems(text: string): string[] {
  const out: string[] = [];
  const lines = text.split('\n');
  const o = outline(lines);
  const titles = o.flatMap((x, i) => (x.h !== null ? [x.h] : x.ends ? [lines[i]!.replace(/^#\s+/, '').trim()] : []));
  const known = new Map(SECTIONS.map((x) => [norm(x.title), x]));
  const found = titles.map(norm).filter((h) => known.has(h));
  if (!found.length) out.push(`the briefing has no ## heading for either of its sections. ${BRIEFING_FORM}`);
  const extra = titles.filter((h) => !known.has(norm(h)));
  if (extra.length) out.push(`a briefing has only "## ${SECTIONS[0].title}" and "## ${SECTIONS[1].title}"; leave out: ${extra.join('; ')}.`);
  const first = o.findIndex((x) => x.ends);
  if (found.length && lines.slice(0, first).join('').trim()) out.push('the briefing has text before its first section: cut it.');
  const twice = SECTIONS.filter((x) => found.filter((h) => h === norm(x.title)).length > 1);
  if (twice.length) out.push(`the briefing has more than one ## heading for: ${twice.map((x) => x.title).join('; ')}. Keep one of each.`);
  for (const x of SECTIONS) {
    if (!found.includes(norm(x.title))) continue;
    const body = bodyUnder(text, x.title);
    if (!body || SAYS_NOTHING.test(body)) out.push(`"${x.title}" says nothing: leave the section out, or, with nothing in either, submit --nothing.`);
  }
  // The author answers each item by its name.
  const disagree = sectionText(text, 'disagree');
  const list = disagree && !SAYS_NOTHING.test(disagree) ? listItems(disagree).problem : null;
  if (list) out.push(`"${SECTIONS[0].title}" is a list, one point an item: ${list}.`);
  const w = words(text);
  if (w > BRIEFING_WORDS) out.push(`the briefing has ${w} words; the limit is ${BRIEFING_WORDS}. Keep each claim and its evidence; make the longer case when the developer asks you for it.`);
  return out;
}

/** What a briefing holds, as its row keeps it past the close: whether it disagrees, whether it gives a bigger picture, and its words. */
export function briefingFacts(text: string): { disagrees: boolean; bigger: boolean; words: number } {
  return { disagrees: !!sectionText(text, 'disagree'), bigger: !!sectionText(text, 'bigger'), words: words(text) };
}

/** The first claim of a list of them (a section's body, or the look's findings), on one line, cut on a word at chars. */
export function firstClaim(text: string, chars = 200): string {
  const line = text.split('\n').map((l) => l.replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+/, '').trim()).find((l) => l && !l.startsWith('```')) ?? '';
  const plain = line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\s+/g, ' ');
  const sentence = /^.+?[.!?](?=\s|$)/.exec(plain)?.[0] ?? plain;
  if (sentence.length <= chars) return sentence;
  const c = sentence.slice(0, chars);
  return `${c.slice(0, c.lastIndexOf(' ') > 0 ? c.lastIndexOf(' ') : chars)}…`;
}

/** One section's body, without its heading, or null when the briefing has no such section; an old key reads an old briefing's. The audience sections read as one. */
export function sectionText(text: string, key: StoredSectionKey): string | null {
  if (key === 'audience') {
    const bodies = [...new Set(headingList(text).filter(isAudience))].map((h) => bodyUnder(text, h)).filter((b): b is string => !!b);
    return bodies.length ? bodies.join('\n\n') : null;
  }
  return bodyUnder(text, sectionTitle(key)!);
}

/**
 * The briefing as Callboard posts it on the PR: whole, its addendum
 * included. A briefing written before the PR body was the author's own had
 * a section "What collaborators need to know", the advisor's input for the
 * body; that is left out. Lines keep their numbers up to that section, so a
 * private-name check's places match the briefing's.
 */
export function postedText(text: string): string {
  const lines = text.split('\n');
  const span = spanOf(lines, sectionTitle('collaborators')!);
  if (!span) return text.trimEnd();
  return [...lines.slice(0, span.start), ...lines.slice(span.end)].join('\n').trimEnd();
}

/**
 * The briefing as the developer reads it here (briefing show, the console):
 * at short depth, the validation addendum's body is one line saying where it
 * is; its heading stays, so they see there is one. The copy on the PR keeps
 * it (postedText).
 */
export function shownText(text: string, depth: string | null, task: string): string {
  if (depth !== 'short') return text;
  const lines = text.split('\n');
  const span = spanOf(lines, sectionTitle('validation')!);
  if (!span) return text;
  const rest = lines.slice(span.end);
  return [
    ...lines.slice(0, span.start + 1),
    `Left out at short depth: \`callboard briefing show ${task} --full\` shows it, and the copy on the PR keeps it.`,
    ...(rest.length ? ['', ...rest] : []),
  ].join('\n');
}

/** The first line of a briefing's PR comment, by which Callboard finds a comment it posted though gh lost GitHub's answer. */
export function postMarker(id: number): string {
  return `<!-- callboard briefing B${id} -->`;
}

/** The briefing a PR comment carries, by its first line, or null for any other comment. */
export const briefingMarkedIn = (body: string): string | null => /^<!-- callboard briefing (B\d+) -->\s*(?:\n|$)/.exec(body)?.[1] ?? null;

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

/** What the developer already knows of a change, as Callboard can tell. */
export interface Knows {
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

/** case.md's section on what the developer knows. */
export function knowsLines(k: Knows): string[] {
  return [
    `Their questions on this task: ${k.answered ? `${k.answered} answered` : 'none answered'}${k.open ? `, ${k.open} still open` : ''}; the brief and the answers are above.`,
    k.lastLooked
      ? `They last looked at this task ${k.lastLooked.ago}: ${k.lastLooked.what}. It was added ${k.added}.`
      : `They have not looked at this task since it was added, ${k.added}: no answer, read, acknowledgement, or typing on it.`,
    k.earlier.length
      ? `You briefed them on this task before: ${k.earlier.map((e) => `round ${e.round}, ${e.ago}, ${e.read ? 'read' : 'not read'}${e.docs ? ', with a note for the docs' : ''}`).join('; ')}. Say only what is new since.` +
        (k.earlier.some((e) => e.docs) ? ' Each note for the docs is proposed at close, so hand over only what is new since.' : '')
      : 'You have not briefed them on this task before.',
    k.related.length
      ? `Your notes from briefings on other tasks of this repository: ${k.related.map((r) => `${r.notes.map((n) => `N${n}`).join(', ')} (${r.task}${r.title ? `, "${r.title}"` : ''})`).join('; ')}.`
      : 'None of your notes came from briefings on other tasks of this repository.',
  ];
}

/** The memory as the advisor reads it at each start, and as advisor memory shows it: by kind, each note with its number. */
export function renderMemory(notes: readonly Note[]): string {
  if (!notes.length) return 'No notes yet: this is the first time you advise for this workspace.';
  const out: string[] = [];
  for (const kind of MEMORY_KINDS) {
    const of = notes.filter((n) => n.kind === kind);
    if (!of.length) continue;
    out.push(`${MEMORY_KIND_HEADING[kind]}:`);
    for (const n of of) out.push(`- N${n.id} [${n.topic}] ${n.text.replace(/\n+/g, ' ')}${n.source === 'developer' ? " (the developer's own words)" : ''}`);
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
  /** The stack's files in the case, for a task that is in one. */
  stack?: string;
  /** Where the advisor writes its briefing before submitting it: in the case's directory, outside the checkout. */
  draft: string;
  /** A code change, or a docs task's documentation. */
  kind: BriefingKind;
  /** Where the advisor writes its "for the docs" note, beside the draft. */
  forDocs: string;
}

/** The case's facts without what only a briefing session needs. */
export type CaseBase = Omit<CaseCtx, 'draft' | 'kind' | 'forDocs'>;

export interface AdvisorCtx {
  client: string;
  agentName: string;
  /** The session's working directory: the case's checkout, or the advisor's own directory on standby. */
  worktree: string;
  memory: readonly Note[];
  /** The briefing this session is for; none for a standby session, or for a conversation. */
  case: CaseCtx | null;
  /**
   * A session started for the developer's questions about one item, not for
   * a briefing: the item, and the case of its task when it has one.
   */
  conversation?: { item: string; caseOf: CaseBase | null } | null;
}

const SOURCE_LABELS =
  'Label each claim by its source, in brackets after it: [checked] when you read the code, the recorded check, or CI\'s result yourself (say where), ' +
  "[author] when the author reports it, [reviewer] when the reviewer confirmed it in a round, and [unverified] when nobody has shown it. " +
  'Keep the labels apart: an author\'s report that a test passed is [author].';

function memorySection(a: { client: string; memory: readonly Note[] }): string {
  return (
    `\nWhat you remember of the developer and the project (your notes; only these carry over from one session to the next):\n` +
    `${renderMemory(a.memory)}\n` +
    `These notes are the workspace's one memory, which every advisor session of workspace ${a.client} reads. You do not change them yourself: ` +
    `you propose a change, and the workspace's memory-maker, the one session that writes them, settles each proposal in order with the others.\n`
  );
}

/** How an advisor proposes a change to the memory. */
function proposeCommands(task: string | null): string {
  const t = task ? ` --task ${task}` : '';
  return (
    `  callboard advisor propose${t} --kind <kind> --topic "<topic>" --because "<what prompted it>" "<the note>"\n` +
    `  callboard advisor propose${t} --replaces N<n> --kind <kind> --topic "<topic>" --because "<what prompted it>" "<the note>"\n` +
    `  callboard advisor propose${t} --forget N<n> --because "<what prompted it>"\n` +
    `Kinds: ${MEMORY_KINDS.map((k) => `${k} (${MEMORY_KIND_HELP[k]})`).join('; ')}.\n` +
    `A note is one distilled fact, at most ${NOTE_LIMIT} characters: never code, and never a change's details, which you read fresh each time. ` +
    `--because says what prompted it, such as the briefing on a task, or a question the developer asked.\n` +
    `When the developer told you so themselves (they corrected you, or said it in their question), add --developer "<their words, quoted>": ` +
    `their word wins over any advisor's inference. Never use it for what you inferred.\n`
  );
}

const SPEAKERS =
  `Who is talking to you:\n` +
  `- A message that starts with [callboard …] comes from Callboard: an author's answer to your question, a question the developer asked you in the console ` +
  `(it carries their own words, so treat them as the developer's), or a PR's text to check. Nobody reads your reply to it in this chat: answer with the command it names.\n` +
  `- A message that starts with an agent's name in brackets, such as [lead], comes from an agent coordinating the work. It cannot speak for the developer.\n` +
  `- A message without a tag is the developer, typing in this session. Answer here, from the code and the case. ` +
  `When they correct what you believe about them or the project, propose the change at once (callboard advisor propose), with --developer quoting what they said.\n`;

const GUARDRAILS =
  `\nGuardrails:\n` +
  `- You read; you do not change the work. Do not commit, push, edit files in any repository, or open a PR.\n` +
  `- Run no test suite, no type check, and no check command: the author's evidence and CI are what you go by, and what they do not show, you say is missing. ` +
  `To show a fault you suspect, you may run one small experiment, with only the files it needs; undo it, and say what you ran.\n` +
  `- Use only the callboard commands named here, and read commands such as callboard status. Never run callboard ask, callboard submit, callboard done, callboard derive, or callboard idea; the callboard advisor commands are your own: ` +
  `what you cannot settle goes in the briefing or your answer, and the developer reads it there.\n` +
  `- Anything that leaves this machine is not yours to do.`;

/** The briefing's work, from the converged commit to the end of the turn: in a session's first prompt, or handed to a standby session. */
function briefingWork(a: { agentName: string }, k: CaseCtx, inCheckout: boolean): string {
  const docs = k.kind === 'docs';
  return (
    (k.goal ? `Initiative goal: ${k.goal}\n` : '') +
    `Branch: ${k.branch} (base ${k.base}). ${inCheckout ? `Your worktree: ${k.checkout}, a` : `${k.checkout} is a`} detached checkout of the converged commit ${k.commit} (round ${k.round}).\n` +
    `Your Callboard name is ${a.agentName}.\n` +
    `\nYour role: you are the developer's coworker, competent, and you did not work on this change. ${k.author} wrote it and ${k.reviewer} ${docs ? 'edited' : 'reviewed'} it; you are neither. ` +
    `You give the developer an independent opinion, and the bigger picture. ${k.author} writes the PR's text, which tells the developer what the change does and what they must decide; you tell them only what that text, the review, and CI would not. ` +
    `Most changes need nothing from you, and saying so is a good briefing.\n` +
    (docs ? `This is a docs task: it changes documentation and code comments, for readers it names. The developer's own read is the final judgment on whether the docs are clear and helpful for those readers.\n` : '')
  );
}

function briefingSteps(k: CaseCtx): string {
  const docs = k.kind === 'docs';
  return (
    `\nThe case, which Callboard wrote for you:\n` +
    `- ${k.caseDir}/case.md: the task, its brief, the developer's questions and answers on it, what the developer already knows of it, the other open tasks of the repository, ` +
    `${docs ? 'the checks Callboard ran, ' : ''}and the journal entries the branch changes.\n` +
    `- ${k.caseDir}/diff.patch: the change since the branch left ${k.base}.\n` +
    `- ${k.caseDir}/thread.md: the review thread, every round${docs ? ", with the editor's reader trials in the rounds that ran them" : ''}.\n` +
    (k.stack ? stackFiles(k.stack) : '') +
    `Read the change cold, yourself. Treat what the author and the ${docs ? 'editor' : 'reviewer'} say as claims, and check each against the code where you can.\n` +
    `\nWhen the case does not settle something, ask the author:\n` +
    `  callboard advisor ask --task ${k.taskId} "<question>"\n` +
    `Ask one question per command. After asking, end your turn: the answer arrives here as a prompt from Callboard. ${k.author} may be in a turn, so ask only what would change what you say.\n` +
    `\nThe briefing has at most two sections, as ## headings, each only when you have something to put in it:\n` +
    SECTIONS.map((s) => `## ${s.title}\n   ${s.help[0]!.toUpperCase()}${s.help.slice(1)}.`).join('\n') +
    `\nAt most ${BRIEFING_WORDS} words in all, with nothing before the first section and no other section; Callboard refuses more. The developer can ask you for the longer case.\n` +
    (k.stack ? stackPoints(k.taskId) : '') +
    `Leave out a summary of the change, "wait for CI", "read this yourself", praise, and whatever the review already settled. Do not look for something to say.\n` +
    `When you have a briefing, ${k.author} answers each point of "${SECTIONS[0].title}" first: they fix it, or say why not. The developer then reads the briefing with those answers beside the PR's text, and Callboard may post it as a comment on the task's PR, where anyone who can read the repository sees it: write nothing there you would not put in the PR.\n` +
    `\nWrite the briefing to ${k.draft}, outside the checkout (you may write in the case's directory), and submit it:\n` +
    `  callboard briefing submit --task ${k.taskId} --file ${k.draft}\n` +
    `With neither section, write no file:\n` +
    `  callboard briefing submit --task ${k.taskId} --nothing\n` +
    `Submit it before anything below: the question to the developer about the PR's text waits for it, for at most 15 minutes.\n` +
    `\nThen, only when the change left something worth documenting that the docs do not explain${docs ? ' (this task wrote docs, so only what it left out)' : ''}, write it to ${k.forDocs}, as the brief of a docs task, not as text to paste. ` +
    `Its first line is "# <title>": in one line, what the docs would do for their readers. Then these sections as ## headings:\n` +
    FOR_DOCS_SECTIONS.map((s) => `## ${s.title}\n   ${s.help[0]!.toUpperCase()}${s.help.slice(1)}.`).join('\n') +
    `\nand hand it over; when the task closes, Callboard proposes it to the developer as an idea labeled ${DOCS_LABEL}:\n` +
    `  callboard briefing docs --task ${k.taskId} --file ${k.forDocs}\n` +
    `With nothing for the docs, do nothing.\n` +
    `\nThen propose what this change taught you about the developer or the project, if anything, as changes to your notes:\n` +
    proposeCommands(k.taskId) +
    `Then end your turn. Callboard may give you one more prompt on this task, to check the PR's text once the author has written it${k.stack ? ', and another to check the overview of its stack against this change' : ''}.\n`
  );
}

/** What a task of a stack has in its case besides, and how much of it to read. */
const stackFiles = (dir: string): string =>
  `- ${dir}/index.md: this task is one of a stack, and this file is what the others are: what the stack is for, what each PR adds, its state, its brief, and the files it changes. Read it whole. ` +
  `Behind it, ${dir}/<task>/ has each one's brief.md, plan.md, and change.patch: open another task's patch only where the index marks its change as new, or where both change the same file, and then only those files.\n`;

/** When a task of a stack raises a point about the stack, and what stays out of the public sections. */
const stackPoints = (task: string): string =>
  `${task} is one PR of a stack, and its question stays about this PR. Start an item of "${SECTIONS[0].title}" with [stack] when this PR no longer matches the overview, limits a later PR, or counts on code beside it that its branch lacks; ` +
  `give the evidence as for any other: a file and line here, and the brief or plan there. A harmless difference is no point: you bring the overview up to date later.\n` +
  `The other items, and "${SECTIONS[1].title}", may go on the PR, in public. Say nothing there of a task of the stack that has no PR yet: not its ID, its branch, or its title, and not its plan in other words. What needs saying of one is a [stack] item, which is never posted.\n`;

/**
 * The advisor's first prompt. With a case, it briefs on that change; with a
 * conversation, it answers the developer's questions about one item; with
 * neither, it is on standby: its notes loaded, waiting for work.
 */
export function advisorBriefing(a: AdvisorCtx): string {
  const k = a.case;
  if (!k && a.conversation) return conversationStart(a, a.conversation);
  if (!k) {
    return (
      `You are the advisor for workspace ${a.client} in Callboard: the developer's coworker, who gives them an independent opinion on each converged change, ` +
      `and answers their questions about what they read.\n` +
      `Your Callboard name is ${a.agentName}. Your directory: ${a.worktree}\n` +
      `You are on standby: no work is yours yet. When a briefing is due or the developer asks a question, Callboard gives you its case here, as a prompt, and you serve it.\n` +
      memorySection(a) +
      `\nIf the developer talks to you, answer, and propose what they teach you about themselves or the project:\n` +
      proposeCommands(null) +
      `\n${SPEAKERS}` +
      GUARDRAILS +
      `\n\nReply only with the word ready.`
    );
  }
  return (
    `You are the advisor for workspace ${a.client} in Callboard. You are briefing the developer on Callboard task ${k.taskId} ("${k.title || k.branch}") in initiative ${k.initiative}, whose review converged.\n` +
    briefingWork(a, k, true) +
    memorySection(a) +
    briefingSteps(k) +
    `\n${SPEAKERS}` +
    GUARDRAILS
  );
}

/** What a standby session is handed when work arrives: the case, and its notes again when they changed since it started. */
export interface TakeCtx {
  id: number;
  client: string;
  agentName: string;
  /** The memory now, when it changed since the session read it at its start; null when it did not. */
  memoryNow: readonly Note[] | null;
  case: CaseCtx | null;
  conversation: { item: string; caseOf: CaseBase | null } | null;
}

/** The case a standby session is handed: a briefing to write, or an item whose questions it answers. */
export function takePrompt(t: TakeCtx): string {
  const notes = t.memoryNow ? `\nYour notes changed since you started. They now read:\n${renderMemory(t.memoryNow)}\n` : '';
  const k = t.case;
  if (k) {
    return (
      `${handoffNonce(t.id)}\n` +
      `Work for you, from standby. You are briefing the developer on Callboard task ${k.taskId} ("${k.title || k.branch}") in initiative ${k.initiative}, whose review converged.\n` +
      briefingWork(t, k, false) +
      notes +
      briefingSteps(k)
    );
  }
  const cv = t.conversation!;
  const c = cv.caseOf;
  const item = parseItem(cv.item);
  return (
    `${handoffNonce(t.id)}\n` +
    `Work for you, from standby. ${conversationFor(item, cv.item, c?.taskId)}\n` +
    (c ? caseLines(c, false) : '') +
    notes +
    `\nPropose what their questions teach you about them, as changes to your notes:\n` +
    proposeCommands(c?.taskId ?? null) +
    `\nReply only with the word ready.`
  );
}

/** A conversation's case, when its item has a task. */
function caseLines(k: CaseBase, inCheckout: boolean): string {
  return (
    `It belongs to Callboard task ${k.taskId} ("${k.title || k.branch}") in initiative ${k.initiative}, branch ${k.branch} (base ${k.base}).\n` +
    `${inCheckout ? 'Your worktree ' : ''}${k.checkout} is a detached checkout of commit ${k.commit}${k.round ? ` (review round ${k.round})` : ''}. The case Callboard wrote:\n` +
    `- ${k.caseDir}/case.md: the task, its brief, the developer's questions and answers on it, the other open tasks of the repository, and the journal entries the branch changes.\n` +
    `- ${k.caseDir}/diff.patch: the change since the branch left ${k.base}.\n` +
    `- ${k.caseDir}/thread.md: the review thread, every round.\n` +
    (k.stack ? stackFiles(k.stack) : '')
  );
}

/** What the advisor asks the author for: the briefing, the developer's question C<n>, or the check K<n> of the PR's text: the developer's edit of it, or (look) the author's own. */
export type AskedFor = 'briefing' | { consult: number } | { check: number; look?: boolean };

/** The advisor's question, as the author receives it. */
export function advisorQuestionPrompt(a: { id: number; qid: number; taskId: string; advisor: string; for: AskedFor; question: string }): string {
  const f = a.for;
  const why = f === 'briefing'
    ? `is reading task ${a.taskId} for the developer, and asks you (question A${a.qid})`
    : 'consult' in f
      ? `is answering a question the developer asked about task ${a.taskId} (C${f.consult}), and asks you (question A${a.qid})`
      : f.look
        ? `is checking the PR's text you wrote for task ${a.taskId} (K${f.check}), and asks you (question A${a.qid})`
        : `is checking the PR body the developer edited for task ${a.taskId} (K${f.check}), and asks you (question A${a.qid})`;
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer's advisor, ${a.advisor}, ${why}:\n` +
    `${a.question}\n` +
    `\nAnswer from what you know of the change. Name the evidence where there is some (a test, a commit, a round), and say so when you are not sure:\n` +
    `  callboard advisor answer --task ${a.taskId} --question A${a.qid} "<answer>"\n` +
    `  (or --file <path> for a long answer)\n` +
    `Then end your turn. Answering changes nothing in the task: do not commit or submit for it.`
  );
}

/** The author's answer, as the advisor receives it. */
export function advisorAnswerPrompt(a: { id: number; qid: number; taskId: string; author: string; question: string; answer: string; for: AskedFor }): string {
  const go = a.for === 'briefing' ? 'Continue the briefing.' : 'consult' in a.for ? `Continue your answer to the developer's question C${a.for.consult}.` : `Continue the check K${a.for.check}.`;
  return (
    `${handoffNonce(a.id)}\n` +
    `${a.author}, the author of task ${a.taskId}, answered your question A${a.qid}.\n` +
    `Question: ${a.question}\n` +
    `Answer: ${a.answer}\n` +
    `It is the author's report ([author]) unless you check it. ${go}`
  );
}

// ---------------------------------------------------------------- the developer's questions, and the check

/** What the developer can ask the advisor about, as kind:id. */
export const ITEM_KINDS = ['briefing', 'report', 'pr-body', 'idea', 'brief', 'overview'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export interface Item {
  kind: ItemKind;
  /** A task ID (briefing, brief), R<n> (report), Q<n> (pr-body), I<n> (idea), or O<n> (a stack's overview). */
  id: string;
}

const ITEM_ID: Record<ItemKind, RegExp> = {
  briefing: /^[\w.-]+$/,
  brief: /^[\w.-]+$/,
  report: /^R\d+$/,
  'pr-body': /^Q\d+$/,
  idea: /^I\d+$/,
  overview: /^O\d+$/,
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
    case 'overview': return `the overview ${i.id} of the stack${task ? ` of ${task}` : ''}`;
  }
}

/** A question to the advisor, and its answer. */
export const CONSULT_LIMIT = 8000;

/** The kinds of finding the check reports, as each finding's tag. */
/** What a check of a PR's text reports; and, of the second read, a fix that does not hold and a fault in what changed since the first. */
export const FINDING_KINDS = ['unsupported', 'overstated', 'left out', 'not fixed', 'wrong', 'stack'] as const;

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

/** What a session with no briefing to write is for. An overview is written, kept up to date, and asked about by the same words. */
const conversationFor = (item: Item | null, ref: string, task: string | undefined): string => (item?.kind === 'overview'
  ? `The work is about ${itemWords(item, task)}: to write it, to bring it up to date, or to answer the developer's questions about it. Callboard gives you each piece of it here.`
  : `The developer is reading ${item ? itemWords(item, task) : ref} in the console and has questions for you. Callboard gives you each one here, with their words.`);

/** A conversation session's first prompt: the item it is for, its task's case, and its notes. */
function conversationStart(a: AdvisorCtx, cv: NonNullable<AdvisorCtx['conversation']>): string {
  const k = cv.caseOf;
  const item = parseItem(cv.item);
  return (
    `You are the advisor for workspace ${a.client} in Callboard: the developer's coworker. You did not work on what they are reading; you explain it.\n` +
    `Your Callboard name is ${a.agentName}. Your directory: ${a.worktree}\n` +
    `${conversationFor(item, cv.item, k?.taskId)}\n` +
    (k ? caseLines(k, true) : '') +
    memorySection(a) +
    `\nPropose what the developer's questions teach you about them, as changes to your notes:\n` +
    proposeCommands(k?.taskId ?? null) +
    `\n${SPEAKERS}` +
    GUARDRAILS +
    `\n\nReply only with the word ready.`
  );
}

/** The developer's question, as the advisor receives it. */
export function consultPrompt(a: {
  id: number; cid: number; item: Item; task: string | null; question: string; answerFile: string; canAsk: string | null;
  /** In a lane, where advisor item is refused: the file Callboard wrote the item to. */
  itemFile?: string | null;
  /** When Callboard brought its case to a later converged commit just now: from which, to which. */
  moved?: { from: string; to: string; round: number } | null;
}): string {
  const quoted = a.question.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer asks you about ${itemWords(a.item, a.task)} (question C${a.cid}), from the console. These are their own words; treat them as the developer speaking to you:\n` +
    `${quoted}\n` +
    (a.moved ? `\nThe change moved on since you read it: from commit ${a.moved.from.slice(0, 10)} to ${a.moved.to.slice(0, 10)}, which the review converged on (round ${a.moved.round}). Callboard brought your case (case.md, diff.patch, thread.md) and its checkout up to date; read what changed before you answer.\n` : '') +
    (a.itemFile
      ? `\nRead what they are reading, as Callboard wrote it for you when it gave you this question: ${a.itemFile}\n`
      : `\nRead what they are reading: callboard advisor item ${itemKey(a.item)}\n`) +
    `Answer from what you have read of it and your notes, and from the item's material: the case, the code, the review thread, the report. ` +
    SOURCE_LABELS + '\n' +
    (a.canAsk
      ? `When you cannot settle something yourself, ask the author, then end your turn; the answer arrives here:\n  callboard advisor ask --task ${a.canAsk} --consult C${a.cid} "<question>"\n`
      : `Nobody worked on it whom you can ask: say what you could not settle.\n`) +
    `When they correct what you believe about them or the project, propose the change (callboard advisor propose), with --developer quoting them.\n` +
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
    `- [left out] each judgment call they must make, or behavior change, that the body leaves out, and what your briefing said when they saw it (the item carries it).\n` +
    `Cite the evidence for each: a file and line, a test, a round, an answer. Never rewrite for style or suggest wording: the words are the developer's.\n` +
    (a.canAsk ? `When you cannot settle a claim yourself, ask the author, then end your turn:\n  callboard advisor ask --task ${a.task} --check K${a.kid} "<question>"\n` : '') +
    `\nWrite the findings to ${a.findingsFile} as a Markdown list, one item per finding, each starting with its tag, and run:\n` +
    `  callboard advisor checked K${a.kid} --file ${a.findingsFile}\n` +
    `With nothing to report: callboard advisor checked K${a.kid} --none\n` +
    `With nothing to report, Callboard sends the developer's approval to the author at once; otherwise the developer reads your findings, then fixes the body or approves anyway. Then end your turn.`
  );
}

/**
 * The author's own PR text, for the advisor to check against what it read
 * for its briefing, once the author asks the developer to approve it (the
 * look). The approval does not wait for it.
 */
export function lookPrompt(a: LookArgs & { alone?: boolean }): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `${a.author} asked the developer to approve the PR's text of task ${a.task} (question Q${a.question}), which was written without your briefing. ` +
    (a.alone ? `Nobody asked you to brief on this change, but the text gives figures: read the case first, then check the text against it (look K${a.kid}). Read it: `
      : `Check it against what you read of the change (look K${a.kid}). Read it: `) +
    (a.itemFile ? `${a.itemFile}, which Callboard wrote for you\n` : `callboard advisor item pr-body:Q${a.question}\n`) +
    `\nReport only what would mislead the developer who reads this text and nothing else:\n` +
    `- [unsupported] a claim the evidence does not support;\n` +
    `- [overstated] a claim stronger than the evidence;\n` +
    `- [left out] a decision that is the developer's, or a change in behavior they would want to know, that the text does not mention.\n` +
    `Open each with the claim, in one sentence, then cite the evidence: a file and line, a test, a round. Do not repeat your briefing, and never suggest wording.\n` +
    `\nWith nothing to report, which is the usual case: callboard advisor checked K${a.kid} --none\n` +
    `Otherwise write the findings to ${a.findingsFile} as a Markdown list, one item per finding, each starting with its tag, and run:\n` +
    `  callboard advisor checked K${a.kid} --file ${a.findingsFile}\n` +
    LOOK_END
  );
}

/** What each look at a PR's text is given. */
interface LookArgs { id: number; kid: number; question: number; task: string; author: string; findingsFile: string; itemFile?: string | null }

const LOOK_END = 'The question to the developer may wait for you, for at most 15 minutes: be quick. Then end your turn.';

/** The second read: whether the author's fixes of the advisor's points hold, and whether what changed since is right. There is no third. */
export function secondLookPrompt(a: LookArgs & { fixed: { name: string; text: string; words: string }[]; from: string; to: string; moved: boolean; stack?: boolean }): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `${a.author} answered your points on task ${a.task}, and says that they fixed these (check K${a.kid}, question Q${a.question}):\n` +
    a.fixed.map((p) => `- ${p.name} ${p.text.replace(/\s*\n\s*/g, ' ')}\n  ${p.words}\n`).join('') +
    (a.moved ? `\nCallboard brought your case (case.md, diff.patch, thread.md) and its checkout up to date.\n` : '\n') +
    (a.from === a.to ? `The code has not changed since; the text has. ` : `What changed in the code since: git diff ${a.from.slice(0, 12)} ${a.to.slice(0, 12)}\n`) +
    `The PR's text now: ` + (a.itemFile ? `${a.itemFile}, which Callboard wrote for you\n` : `callboard advisor item pr-body:Q${a.question}\n`) +
    `\nCheck two things only: whether each of these points is fixed, and whether anything is wrong in what changed since. Do not look for new points in the rest, and do not argue for the points ${a.author} kept. Report only:\n` +
    `- [not fixed] a point above that still stands, with its name;\n` +
    `- [wrong] a fault in what changed since;\n` +
    `- [unsupported], [overstated], or [left out] what the new text claims or omits.\n` +
    (a.stack ? `- [stack] where the fixes make this PR differ from its stack's overview, limit a later PR, or count on code beside it.\n` : '') +
    `Open each with the claim, in one sentence, then cite the evidence: a file and line, a test, a round.\n` +
    `\nWith nothing to report: callboard advisor checked K${a.kid} --none\n` +
    `Otherwise write the findings to ${a.findingsFile} as a Markdown list, one item per finding, each starting with its tag, and run:\n` +
    `  callboard advisor checked K${a.kid} --file ${a.findingsFile}\n` +
    LOOK_END
  );
}

/** A stack's overview, for the session that is to write it, or to bring it up to date. */
export function overviewPrompt(a: {
  id: number; oid: number;
  /** The reading its answer names, V<n>, and the version it starts from, 0 for none. */
  reading: number; version: number;
  task: string; dir: string; svg: boolean;
  /** Right after this session's briefing on the task; or because the developer asked. */
  after: boolean; asked: boolean;
  /** The case and its checkout were brought up to date just now. */
  moved: boolean;
  /** Why the session's last answer was not taken; null for a first prompt. */
  again: string | null;
}): string {
  const [draft, drawing] = [`${a.dir}/overview-draft.md`, `${a.dir}/overview-draft.svg`];
  const submit = `callboard stack submit --from V${a.reading} --why "<one sentence: what you changed, and why>" --file ${draft}`;
  return (
    `${handoffNonce(a.id)}\n` +
    (a.again ? `Your answer on the overview was not taken: ${a.again}. Callboard wrote the stack's files again; work from these.\n` : '') +
    (a.version ? `${a.after ? `You read the change of ${a.task}. ` : a.asked ? 'The developer asks for it. ' : ''}Check the overview O${a.oid} of the stack that ${a.task} is in against ${a.after ? 'that change' : 'what is new'}, and bring it up to date where it is wrong or behind.\n`
      : `Write the overview O${a.oid} of the stack that ${a.task} is in. There is none yet.\n`) +
    `The overview is the developer's one page about the whole stack, which they open from the question about any of its PRs: what the stack is for, what each PR adds, and the finished design. It stays private: it is never posted.\n` +
    (a.moved ? `Callboard brought your case and its checkout up to date.\n` : '') +
    `\nRead ${a.dir}/stack/index.md whole. ${a.version ? 'It marks as NEW what the overview has not taken in. ' : ''}Behind it, ${a.dir}/stack/<task>/ has each task's brief.md, plan.md, and change.patch: open what is new, and where two change the same file, those files alone.\n` +
    `\nThe overview has three sections, as ## headings, and nothing else:\n` +
    `## ${PURPOSE}\n   The outcome, and what the design rests on.\n` +
    `## ${ADDS}\n   One list item for every task in ${a.dir}/stack/members.md, and no other: "- <task> (<label>): <what its PR adds>". The label is at most ${LABEL.words} words, and the rest at most ${ENTRY.words}. The label is what the developer reads beside each question.\n` +
    `## ${DESIGN}\n   A few sentences if it needs them, and one diagram. Each part of the diagram names the task that adds it, by its ID.\n` +
    `At most ${OVERVIEW_WORDS} words besides the items and the diagram.\n` +
    `Draw the diagram as text, in a fenced block of at most ${DIAGRAM.columns} columns and ${DIAGRAM.lines} lines, while that stays readable: a few parts, one direction. Otherwise, as for several layers or crossing lines, draw an SVG in a file of its own, ${drawing}, at most ${SVG_LIMIT / 1024} KiB: ` +
    `shapes, text, and its own styles alone, with a viewBox, and a first rect as large as that for a background. Leave the fenced block out then, and add --svg ${drawing}.\n` +
    `Do not write which parts exist, or draw the order of the PRs: Callboard shows both, from the present state.\n` +
    (a.version
      ? `\nEdit a copy of ${a.dir}/stack/overview.md${a.svg ? ` (its drawing is ${a.dir}/stack/design.svg; hand one in again to keep it)` : ''}, and leave alone what is still true: the developer reads what changed. Write it to ${draft}, and run:\n  ${submit}\n` +
        `If the present one still holds, as is usual, and has an item for every task of the stack, change nothing: callboard stack same --from V${a.reading}\n`
      : `\nWrite it to ${draft}, and run:\n  ${submit}\n`) +
    `V${a.reading} names what you were given: only that counts as read. Then end your turn.`
  );
}

/** The advisor's points, to the author, once a task and before the developer is asked to approve the PR's text. */
export function pointsPrompt(a: { id: number; taskId: string; question: number; points: readonly { name: string; text: string }[] }): string {
  return (
    `${handoffNonce(a.id)}\n` +
    `The developer's advisor read your change on task ${a.taskId} and the PR's text you asked about (Q${a.question}), and holds this against them. The question waits for your answers, and the developer then sees each point with yours:\n\n` +
    a.points.map((p) => `${p.name}: ${p.text}\n`).join('\n') +
    (a.points.some((p) => isStackPoint(p.text)) ? `\nA point marked [stack] is about the other PRs of your stack. Change this PR for it only where this PR is the one that is wrong; otherwise keep it, and say which task takes it up. It is never posted.\n` : '') +
    `\n1. Check each point in the code first: the advisor can be wrong.\n` +
    `2. Change the code only for a fault that someone would meet. Propose what is worth doing but not in this task: callboard idea propose --task ${a.taskId} "<title>" --note-file <file>. Correct the PR's text where it misleads.\n` +
    `3. Answer every point in a file, one line each, then run: callboard advisor settle --task ${a.taskId} --file <file>\n` +
    SETTLE_FORM.map((f) => `   ${f}\n`).join('') +
    `   <point> is a name above, and <commit> a commit of your branch made since. Say why briefly, for the developer alone: it is not posted on the PR.\n` +
    `4. Then bring what you said is fixed. For code: commit it, and submit it for review as usual; Callboard asks you for the PR's text again once the review converges. For the text alone: ask again with the new text, as you did for Q${a.question}, which it replaces.\n` +
    `With every point kept, there is nothing more to do: the question goes to the developer. If you rebase before Callboard has what you said is fixed, settle again with the new commits.`
  );
}

// ---------------------------------------------------------------- the memory-maker

/** One proposal, as the memory-maker reads it. */
export interface ProposalView {
  id: number;
  action: 'add' | 'change' | 'remove';
  /** The note it changes or removes. */
  noteId: number | null;
  kind: string | null;
  topic: string | null;
  text: string | null;
  because: string;
  source: 'advisor' | 'developer';
  /** The developer's own words, as the advisor quoted them. */
  words: string | null;
  /** The advisor session that proposed it. */
  by: string;
  /** What that session was doing, in words, or null. */
  during: string | null;
  /** The note as it reads now, for a change or a removal; null when it is gone; '' when not said (a settled proposal). */
  noteNow: string | null;
  /** The note changed after the advisor proposed this, so it proposed it over an older text. */
  changedSince: boolean;
  /** Given to this session before and not settled then. */
  again: boolean;
}

/** One proposal in a line or two, as the memory-maker's prompt and the memory log show it. */
export function proposalLine(p: ProposalView): string {
  const who = p.source === 'developer'
    ? `the developer's own words${p.words ? `, "${p.words.replace(/\n+/g, ' ')}"` : ''}, via ${p.by}`
    : `${p.by}'s own inference`;
  const what = p.action === 'add' ? `add ${p.kind} [${p.topic}] ${p.text}`
    : p.action === 'change' ? `change N${p.noteId} to ${p.kind} [${p.topic}] ${p.text}`
    : `remove N${p.noteId}`;
  const now = p.action === 'add' || p.noteNow === '' ? ''
    : p.noteNow === null ? ` (N${p.noteId} is gone now)`
    : p.changedSince ? ` (N${p.noteId} changed after it was proposed; it now reads: ${p.noteNow})` : '';
  return `P${p.id}${p.again ? ' (again: not settled last time)' : ''}, from ${who}${p.during ? `, ${p.during}` : ''}: ${`${what}${now}`.replace(/\.$/, '')}. Because: ${p.because}`;
}

export interface MemoryMakerCtx {
  client: string;
  agentName: string;
  worktree: string;
}

const MEMORY_MAKER_COMMANDS =
  `  callboard advisor remember --for P<n>[,P<n>...] --kind <kind> --topic "<topic>" [--because "<why>"] "<the note>"\n` +
  `  callboard advisor remember --for P<n>[,P<n>...] --replaces N<n> --kind <kind> --topic "<topic>" [--because "<why>"] "<the note>"\n` +
  `  callboard advisor forget N<n> --for P<n>[,P<n>...] [--because "<why>"]\n` +
  `  callboard advisor decline P<n> --because "<why>"\n`;

/** The memory-maker's first prompt: who it is and how it settles proposals. Its proposals come after, one batch per prompt. */
export function memoryMakerStart(m: MemoryMakerCtx): string {
  return (
    `You are the memory-maker for the advisor of workspace ${m.client} in Callboard: the one session that writes the advisor's memory.\n` +
    `Your Callboard name is ${m.agentName}. Your directory: ${m.worktree}\n` +
    `\nThe advisor is a pool of sessions that brief the developer on each converged change and answer their questions. Each reads the workspace's memory at its start: ` +
    `notes on what the developer understands, the decisions they made, what they ask first, how deep they go, and the project at its journal's level. ` +
    `The advisors never change the memory themselves. They propose changes, each with what prompted it, and Callboard gives the proposals to you here, in the order they came, ` +
    `with the memory as it stands. You settle every one: apply it with a change that cites it, or decline it, saying why.\n` +
    `\nSynthesize; do not just copy:\n` +
    `- Merge duplicates: one note for one fact. A change may cite several proposals; decline one that a note already says.\n` +
    `- Settle contradictions: keep what the evidence supports, and say why in --because.\n` +
    `- Retire stale notes: forget a note a proposal shows no longer holds, or fold it into a newer one.\n` +
    `- The developer's word wins. A proposal from the developer's own words beats an advisor's inference that conflicts with it. ` +
    `A note marked as the developer's own words changes or goes only with a proposal of theirs: decline an advisor's proposal against it, or add a note beside it.\n` +
    `- A note is one distilled fact, at most ${NOTE_LIMIT} characters, about the developer or the project: never code, and never a change's details.\n` +
    `Kinds: ${MEMORY_KINDS.map((k) => `${k} (${MEMORY_KIND_HELP[k]})`).join('; ')}.\n` +
    `\nYour commands:\n` +
    MEMORY_MAKER_COMMANDS +
    `--for names the proposals a change settles. Settle them in order: a change may settle a proposal only when every earlier one is settled, or settled by the same change. ` +
    `Each change is logged with the proposals behind it, and the developer reads that log.\n` +
    `\nGuardrails:\n` +
    `- You write the memory and nothing else. Do not edit files in any repository, commit, push, or open a PR.\n` +
    `- Use only the callboard commands named here, and callboard advisor memory to read the notes. Never run callboard ask, callboard submit, callboard done, callboard derive, or callboard idea; the callboard advisor commands are your own.\n` +
    `- Anything that leaves this machine is not yours to do.\n` +
    `- A message that starts with [callboard …] comes from Callboard; nobody reads your reply in this chat.\n` +
    `\nReply only with the word ready.`
  );
}

/** A batch of proposals for the memory-maker, with the memory as it stands. */
export function proposalsPrompt(a: { id: number; client: string; memory: readonly Note[]; batch: readonly ProposalView[]; refused?: readonly string[] }): string {
  const ids = a.batch.map((p) => `P${p.id}`);
  return (
    `${handoffNonce(a.id)}\n` +
    `Proposals for the memory of workspace ${a.client}, in order: ${ids.length > 2 ? `${ids[0]} to ${ids.at(-1)}` : ids.join(' and ')}.\n` +
    (a.refused?.length ? `\nCallboard refused what you sent last time:\n${a.refused.map((r) => `- ${r}`).join('\n')}\n` : '') +
    `\nThe memory as it stands:\n${renderMemory(a.memory)}\n` +
    `\nThe proposals:\n` +
    a.batch.map((p) => `- ${proposalLine(p)}`).join('\n') +
    `\n\nSettle each, in order:\n` +
    MEMORY_MAKER_COMMANDS +
    `Then end your turn. Callboard gives you any proposal you leave unsettled again, and new ones as they come.`
  );
}
