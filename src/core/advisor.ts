// The advisor: a workspace's pool of sessions that read each converged change
// cold and brief the developer before the PR body is drafted, and its
// memory-maker, the one session that writes the workspace's memory from the
// advisors' proposals. This is the text they and the author receive, the
// briefing's fixed sections, and how the memory and the proposals read.
// Pure: no I/O.
import { handoffNonce } from './prompts.ts';
import { BRIEFING_DEPTHS } from './prefs.ts';
import { filePlace, hasList, sentences, sourceLabel, words } from './prose.ts';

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

/** The most a TL;DR holds, and a docs task's Summary: briefing submit refuses more. */
export const TLDR_SENTENCES = 2;
export const TLDR_WORDS = 50;
export const SUMMARY_WORDS = 150;
/** How Callboard counts sentences (src/core/prose.ts), as the prompt and the refusal say it. */
const SENTENCE_RULE = 'a sentence ends at a period, !, ?, or … before a space, or at a blank line; abbreviations such as e.g., versions, file names, and code spans end none';

const ACTIONS = {
  key: 'actions', title: 'Action Items',
  help: 'everything that may call for the developer\'s action, grouped under kinds, each kind a bold line followed by its items as a list, each item ending with the action you suggest',
} as const;

/**
 * A code change's briefing's sections, in order: the point first, what the
 * change means for each of its readers, then everything that may call for
 * the developer's action in one place, and the validation last, for a reader
 * who wants it. key is what advisor ask --section takes. The audience
 * section is one or more ## headings, each "If you …".
 */
export const SECTIONS = [
  {
    key: 'tldr', title: 'TL;DR',
    help: `at most two sentences and ${TLDR_WORDS} words, in plain words: what changes for the person reading, and anything in Action Items they must not miss. ` +
      'It has no list, source label, file path, or line number: that evidence belongs in the sections below. Callboard refuses a TL;DR over either limit, or with any of those ' +
      `(${SENTENCE_RULE}). It finds a path by its extension, its line, or a start such as ./ or ~/; leave out one without them, such as bin/tool, yourself.\n` +
      '   Good: "A failing operation now stops after three tries, and the status line says why. Action Items asks you whether three is enough."\n' +
      '   Bad: "This PR adds a retry budget (`src/retry.ts:40`) [checked: git diff], threads it through the client, the queue, and the status line, and resolves six review findings: 1. ..."',
  },
  { key: 'why', title: 'Why it exists', help: "the problem in the developer's own terms, linked to the request, the brief, and the developer's earlier words" },
  { key: 'insight', title: 'The key insight', help: 'the one idea that makes the change work, or that the change hinges on' },
  {
    key: 'audience', title: 'If you …',
    help: 'one section per reader the change affects, each titled for that reader, "If you are …" or "If you …" (such as "If you run leads across workspaces"): ' +
      'how the change affects that reader, what they see and do now, not a tour of the files',
  },
  ACTIONS,
  {
    key: 'validation', title: 'Addendum: validation (optional)',
    help: 'terse: what was tested, by whom, at which commit; what the reviewer found and how each finding was resolved; what remains unverified',
  },
] as const;

/**
 * A docs task's briefing's sections. It has no validation addendum: the
 * docs' pinned revisions, checks, and reader trials stay in callboard docs
 * show and the review thread, and what they left open is an action item.
 */
export const DOCS_SECTIONS = [
  {
    key: 'summary', title: 'Summary',
    help: `in plain words, what the docs now tell their readers, in at most ${SUMMARY_WORDS} words of prose, with no list or source label; name a page by its title. ` +
      'Say so when Action Items holds something the developer must not miss. Callboard refuses a Summary over the limit, or with a list or a label',
  },
  ACTIONS,
] as const;

/** The kinds Action Items groups its items under, each a bold line; the list is open, and a kind with no items is left out. */
export const ACTION_KINDS = [
  { title: 'Review judgment calls', help: 'decisions the author or reviewer made that the developer might have made differently, each with its alternative: accept, or overrule' },
  {
    title: 'Double-check risks', help: 'what to check or watch after the merge',
    docsHelp: 'what the checks left open: each check that failed or never ran, one the developer accepted though it failed, a reader trial whose reader did not reach its goal, a goal with no trial since its section changed in substance, and a claim nobody checked against the code. ' +
      "What passed needs no item: callboard docs show and the review thread keep it. An editor's note the author left out needs no item either",
  },
  {
    title: 'Read for yourself', help: "passages or code worth the developer's own read, and why",
    docsHelp: "the passages the developer should read before approving, and why: their own read is the final judgment on whether the docs are clear and helpful",
  },
  { title: 'Decide open questions', help: "what you couldn't settle" },
  { title: 'Review a mistake', help: 'something you found wrong' },
] as const;

/**
 * The sections of briefings written before the structures above, read only
 * from storage, as are a docs task's briefings written with SECTIONS: a briefing stored with them still shows, posts, and counts,
 * and a question the advisor asked under one of their keys still names it.
 */
export const LEGACY_SECTIONS = [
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

export type SectionKey = (typeof SECTIONS)[number]['key'] | (typeof DOCS_SECTIONS)[number]['key'];
export type StoredSectionKey = SectionKey | (typeof LEGACY_SECTIONS)[number]['key'];
export interface Section { key: SectionKey; title: string; help: string }

/** The sections this kind of briefing has now, in order. */
export function sectionsFor(kind: BriefingKind): readonly Section[] {
  return kind === 'docs' ? DOCS_SECTIONS : SECTIONS;
}

/** Every section, now and as stored, each key once. */
const ALL_SECTIONS: readonly { key: StoredSectionKey; title: string }[] = [DOCS_SECTIONS[0], ...SECTIONS, ...LEGACY_SECTIONS];

/** A section the advisor may ask about now, by key, in this kind of briefing (a code change's by default). */
export function sectionOf(key: string, kind: BriefingKind = 'code'): Section | undefined {
  return sectionsFor(kind).find((s) => s.key === key);
}

/** The title of any section a stored briefing or question names, new or old. */
export function sectionTitle(key: string): string | undefined {
  return ALL_SECTIONS.find((s) => s.key === key)?.title;
}

/** How many questions to the author served each section, by title: the sections now, in order, then old ones a stored question names; sections no question served are left out. */
export function bySectionOf(sections: readonly (string | null)[]): [string, number][] {
  return ALL_SECTIONS.map((s) => [s.title, sections.filter((x) => x === s.key).length] as [string, number]).filter(([, n]) => n);
}

/** case.md's section on the task's readers: the audiences of the briefing's "If you …" sections, or of a docs task's Summary. */
export function readersLines(readers: readonly string[], kind: BriefingKind = 'code'): string[] {
  if (kind === 'docs') {
    return readers.length
      ? ['## Readers', '', 'The task declares these readers; Summary says what the docs now tell them:', '', ...readers.map((r) => `- ${r}`), '']
      : ['## Readers', '', 'None declared: Summary says who the docs are for, and what they now tell them.', ''];
  }
  return readers.length
    ? ['## Readers', '', 'The task declares these readers; write one "If you …" section for each:', '', ...readers.map((r) => `- ${r}`), '']
    : ['## Readers', '', 'None declared: name the readers the change affects, and write one "If you …" section for each.', ''];
}

/** How deep a briefing goes. briefing.depth sets the default; the advisor sets each briefing's from what the developer knows. */
export const DEPTHS = BRIEFING_DEPTHS;
export type Depth = (typeof DEPTHS)[number];
export const isDepth = (s: string): s is Depth => (DEPTHS as readonly string[]).includes(s);

export const DEPTH_HELP: Record<Depth, string> = {
  short: "TL;DR and Action Items in full, the other sections in a few lines each; write the addendum anyway: Callboard leaves it out of the developer's copy at this depth, and the copy on the PR keeps it",
  normal: 'each section in full, brief where they know the ground',
  deep: 'each section in full, with each concept behind the change explained from the code and its key paths walked through',
};

/** The same for a docs task's briefing: Summary keeps its limit at every depth. */
const DOCS_DEPTH_HELP: Record<Depth, string> = {
  short: 'Summary in two or three sentences, and Action Items in full',
  normal: 'both sections in full',
  deep: 'both sections in full, with what the developer needs to decide each action item explained from the docs and the code they describe',
};

const depthHelp = (kind: BriefingKind, d: Depth) => (kind === 'docs' ? DOCS_DEPTH_HELP : DEPTH_HELP)[d];

/** A briefing's text is limited to this, by the command and again when Callboard ingests it. */
export const BRIEFING_LIMIT = 64 * 1024;
/** An answer to the advisor, and a question to the author. */
export const ANSWER_LIMIT = 16 * 1024;
export const QUESTION_LIMIT = 2000;

const heading = (line: string) => /^##\s+(.+?)\s*#*\s*$/.exec(line)?.[1] ?? null;
const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

/** A fence's opening line: after any indentation, list markers, or quote marks, three or more backticks (with no backtick after them) or tildes. */
const FENCE_OPEN = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)]|>)[ \t]+)*(?:>[ \t]*)?(`{3,}(?!.*`)|~{3,})/;
/** A fence's closing line, at any indentation, as a fence in a list item closes, or after quote marks. */
const FENCE_CLOSE = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*$/;

/**
 * Each line's ## heading, or null, and whether it ends a section (a # or ##
 * heading). A line inside a fenced code block is neither: a shell comment
 * there is code, not a heading. A fence may open on a list item's or a
 * quote's line, and closes on a line of the same character, at least as
 * long, at any indentation. A line's CR, from CRLF line ends, is ignored.
 */
function outline(lines: readonly string[]): { h: string | null; ends: boolean }[] {
  let open: string | null = null;
  // A CRLF text split on LF keeps each line's CR: read each line without it, and leave the text as it is.
  return lines.map((raw) => {
    const l = raw.replace(/\r$/, '');
    if (open !== null) {
      const f = FENCE_CLOSE.exec(l)?.[1];
      if (f && f[0] === open[0] && f.length >= open.length) open = null;
      return { h: null, ends: false };
    }
    const f = FENCE_OPEN.exec(l)?.[1];
    if (f) {
      open = f;
      return { h: null, ends: false };
    }
    return { h: heading(l), ends: /^#{1,2}\s/.test(l) };
  });
}

/** A text's ## headings, outside fenced code. */
const headingList = (text: string) => outline(text.split('\n')).map((o) => o.h).filter((h): h is string => !!h);

function headingsOf(text: string): Set<string> {
  return new Set(headingList(text).map(norm));
}

const isAudience = (h: string) => /^if you\b/.test(norm(h));

/** The sections a briefing's ## headings leave out, by title: one of them is any "If you …" heading. */
export function missingSections(text: string, kind: BriefingKind = 'code'): string[] {
  const found = headingsOf(text);
  return sectionsFor(kind).filter((s) => !(s.key === 'audience' ? [...found].some(isAudience) : found.has(norm(s.title)))).map((s) => s.title);
}

/**
 * What a briefing with every section still breaks: its opening, a TL;DR or
 * a docs task's Summary, over its limit or holding what belongs below it; a
 * section it has twice; and any a docs task's briefing has besides its two. Each problem
 * reads after "the briefing: " and says what to cut.
 */
export function openingProblems(text: string, kind: BriefingKind): string[] {
  const docs = kind === 'docs';
  const out: string[] = [];
  const { key, title } = sectionsFor(kind)[0]!;
  const body = sectionText(text, key);
  const cut = docs
    ? 'Cut it to what the docs now tell their readers; what needs the developer goes in Action Items.'
    : 'Cut it to what changes for the person reading and what in Action Items they must not miss; how it works and what was checked go in the sections below.';
  if (!body) out.push(`the ${title} is empty. ${docs ? 'Say what the docs now tell their readers.' : 'Say what changes for the person reading.'}`);
  else {
    const s = sentences(body);
    const w = words(body);
    const most = docs ? SUMMARY_WORDS : TLDR_WORDS;
    if (!docs && s > TLDR_SENTENCES) out.push(`the ${title} has ${s} sentences; the limit is ${TLDR_SENTENCES} (${SENTENCE_RULE}). ${cut}`);
    if (w > most) out.push(`the ${title} has ${w} words; the limit is ${most}. ${cut}`);
    if (hasList(body)) out.push(`the ${title} has a list. Write it as ${docs ? 'prose' : `at most ${TLDR_SENTENCES} sentences`}.`);
    const label = sourceLabel(body);
    if (label) out.push(`the ${title} has a source label, ${label}. Cut it: labels go in ${docs ? 'Action Items' : 'the sections below'}.`);
    const place = docs ? null : filePlace(body);
    if (place) out.push(`the ${title} names a file path or line, ${place}. Cut it: say what it is in plain words, and name it in the sections below.`);
  }
  // Everything that reads a section reads the first with its heading: a second would go on the PR unchecked.
  const found = headingList(text).map(norm);
  const twice = sectionsFor(kind).filter((x) => x.key !== 'audience' && found.filter((h) => h === norm(x.title)).length > 1);
  if (twice.length) out.push(`the briefing has more than one ## heading for: ${twice.map((x) => x.title).join('; ')}. Keep one of each.`);
  if (docs) {
    const known = new Set(DOCS_SECTIONS.map((x) => norm(x.title)));
    const lines = text.split('\n');
    const o = outline(lines);
    const first = o.findIndex((x) => x.h !== null);
    // A # heading below the first section ends it, so it starts a section too; above it, it is the briefing's title.
    const extra = o.flatMap((x, i) => (x.h !== null ? (known.has(norm(x.h)) ? [] : [x.h]) : x.ends && i > first ? [lines[i]!.replace(/^#\s+/, '').trim()] : []));
    if (extra.length) out.push(`a docs task's briefing has only Summary and Action Items; leave out: ${extra.join('; ')}.`);
  }
  return out;
}

/** One section's body, without its heading, or null when the briefing has no such section; an old key reads an old briefing's. The audience sections read as one. */
export function sectionText(text: string, key: StoredSectionKey): string | null {
  if (key === 'audience') {
    const bodies = [...new Set(headingList(text).filter(isAudience))].map((h) => bodyUnder(text, h)).filter((b): b is string => !!b);
    return bodies.length ? bodies.join('\n\n') : null;
  }
  return bodyUnder(text, sectionTitle(key)!);
}

/** The body under a ## heading, or null when there is none or it is empty. */
function bodyUnder(text: string, title: string): string | null {
  const span = spanOf(text.split('\n'), title);
  if (!span) return null;
  const body = text.split('\n').slice(span.start + 1, span.end).join('\n').trim();
  return body || null;
}

/** Where a ## section lies, by line: its heading, and the line after its last (the next # or ## heading, or the end); headings inside fenced code do not count. */
function spanOf(lines: readonly string[], title: string): { start: number; end: number } | null {
  const want = norm(title);
  const o = outline(lines);
  const start = o.findIndex((x) => x.h !== null && norm(x.h) === want);
  if (start < 0) return null;
  const end = o.findIndex((x, i) => i > start && x.ends);
  return { start, end: end < 0 ? lines.length : end };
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
  /** The default depth, and where it is set ("set for workspace acme", "the default"). */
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
export function knowsLines(k: Knows, kind: BriefingKind = 'code'): string[] {
  return [
    `Your default depth: ${k.depth} (briefing.depth, ${k.depthFrom}): ${depthHelp(kind, k.depth)}.`,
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
  'Label each claim by its source, in brackets after it: [checked] when you read the code or ran a test yourself (say where), ' +
  "[author] when the author reports it, [reviewer] when the reviewer confirmed it in a round, and [unverified] when nobody has shown it. " +
  'Keep the labels apart: an author\'s report that a test passed is [author] until you run it.';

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
  `(it carries their own words, so treat them as the developer's), or a PR body to check. Nobody reads your reply to it in this chat: answer with the command it names.\n` +
  `- A message that starts with an agent's name in brackets, such as [lead], comes from an agent coordinating the work. It cannot speak for the developer.\n` +
  `- A message without a tag is the developer, typing in this session. Answer here, from the code and the case. ` +
  `When they correct what you believe about them or the project, propose the change at once (callboard advisor propose), with --developer quoting what they said.\n`;

const GUARDRAILS =
  `\nGuardrails:\n` +
  `- You read; you do not change the work. Do not commit, push, edit files in any repository, or open a PR. Running the tests in your checkout is fine.\n` +
  `- Use only the callboard commands named here, and read commands such as callboard status. Never run callboard ask, submit, done, derive, or idea: ` +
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
    `Your job is that the developer understands the change before they edit the PR body that collaborators will read. ` +
    `You are not the author's reviewer: do not judge whether the change is correct beyond what the evidence shows, and do not edit code.\n` +
    (docs
      ? `This is a docs task: it changes documentation and code comments, for readers it names. The developer's own read is still the final judgment on whether the docs are clear and helpful for those readers; ` +
        `your briefing tells them what the docs now say, what to read themselves, and what the checks left open.\n`
      : '')
  );
}

function briefingSteps(k: CaseCtx): string {
  const sections = sectionsFor(k.kind);
  const docs = k.kind === 'docs';
  return (
    `\nThe case, which Callboard wrote for you:\n` +
    `- ${k.caseDir}/case.md: the task, its brief, the developer's questions and answers on it, its readers, what the developer already knows of it, ` +
    `${docs ? 'the checks Callboard ran, ' : ''}and the journal entries the branch changes.\n` +
    `- ${k.caseDir}/diff.patch: the change since the branch left ${k.base}.\n` +
    `- ${k.caseDir}/thread.md: the review thread, every round${docs ? ", with the editor's reader trials in the rounds that ran them" : ''}.\n` +
    `Read the change cold, yourself. Treat what the author and the ${docs ? 'editor' : 'reviewer'} say as claims, and check each against the code and the tests where you can.\n` +
    `\nWhen the case does not settle something a section of the briefing needs, ask the author:\n` +
    `  callboard advisor ask --task ${k.taskId} --section <section> "<question>"\n` +
    `<section> is one of ${sections.map((s) => s.key).join(', ')}. Ask one question per command, as many as the briefing needs. ` +
    `Each is recorded with its section, and the developer sees how many you asked. After asking, end your turn: the answer arrives here as a prompt from Callboard.\n` +
    `\nThe briefing is for the developer, and Callboard posts the one their approval of the PR body shows, whole, as a comment on the task's PR, where anyone who can read the repository sees it. ` +
    `Write nothing there you would not put in the PR. The PR body is the author's: write the briefing for the developer, not as input for the body. ` +
    `Write it in Markdown, with these sections as ## headings, in this order:\n` +
    sections.map((s) => `## ${s.title}\n   ${s.help[0]!.toUpperCase()}${s.help.slice(1)}.`).join('\n') +
    (docs
      ? `\nThese two sections only. The readers: case.md lists the task's readers under "Readers".\n`
      : `\nThe readers: case.md lists the task's readers under "Readers"; write an "If you …" section for each, or, with none declared, for each reader the change affects.\n`) +
    `Action Items' kinds, each a bold line, as **${ACTION_KINDS[0].title}**, with its items as a list below it:\n` +
    ACTION_KINDS.map((x) => `- **${x.title}**: ${docs && 'docsHelp' in x ? x.docsHelp : x.help}.`).join('\n') +
    `\nThe list is open: add a kind the change calls for. A kind with no items is left out; with no items at all, the section reads: None. ` +
    `Put each item in one place: Action Items, not ${docs ? 'Summary' : 'the other sections'}, holds what may need the developer.${docs ? '' : ' Keep the addendum terse; its heading tells the reader it is optional.'}\n` +
    `\n${SOURCE_LABELS} This holds for every claim except in the ${sections[0]!.title}, which has no labels: label the claim where a section below ${docs ? 'depends on' : 'explains'} it.\n` +
    `\nIts depth follows what the developer already knows: case.md lists it under "What the developer already knows", beside the brief, and your notes add what earlier briefings taught you. ` +
    `Go shorter where they know the ground or looked recently, deeper where it is new to them or they have been away. ` +
    `Their default is ${k.depth}: ${depthHelp(k.kind, k.depth)}. The depths: ${DEPTHS.map((d) => `${d} (${depthHelp(k.kind, d)})`).join('; ')}. ` +
    `They can always ask you for more in the console.\n` +
    `\nCallboard's copy of a briefing is deleted when the task closes; the comment on the PR stays. Before the close, the part worth keeping goes to the docs: write it to ${k.forDocs}, as the brief of a docs task, not as text to paste. ` +
    `Its first line is "# <title>": in one line, what the docs would do for their readers. Then these sections as ## headings:\n` +
    FOR_DOCS_SECTIONS.map((s) => `## ${s.title}\n   ${s.help[0]!.toUpperCase()}${s.help.slice(1)}.`).join('\n') +
    `\nLeave out what the docs already explain${docs ? '. This task wrote docs, so hand over only what it left out, such as a gap a reader trial found outside its scope' : ''}. ` +
    `At close, Callboard proposes it to the developer as an idea labeled ${DOCS_LABEL}. With nothing worth documenting, say why with --no-docs instead.\n` +
    `\nWrite the briefing to ${k.draft}, outside the checkout (you may write in the case's directory), and submit it with the depth you chose:\n` +
    `  callboard briefing submit --task ${k.taskId} --file ${k.draft} --depth <${DEPTHS.join('|')}> --docs ${k.forDocs} --kind ${k.kind}\n` +
    `  (or, with nothing for the docs: --no-docs "<why>" in place of --docs)\n` +
    `\nThen propose what this briefing taught you about the developer or the project, as changes to your notes:\n` +
    proposeCommands(k.taskId) +
    `Then end your turn. Ending it after the briefing tells Callboard your proposals are in; the next briefing starts with only your notes.\n`
  );
}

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
      `You are the advisor for workspace ${a.client} in Callboard: the developer's coworker, who briefs them on each converged change before its PR body is drafted, ` +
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
    `Work for you, from standby. The developer is reading ${item ? itemWords(item, c?.taskId) : cv.item} in the console and has questions for you. ` +
    `Callboard gives you each one here, with their words.\n` +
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
    `- ${k.caseDir}/case.md: the task, its brief, the developer's questions and answers on it, and the journal entries the branch changes.\n` +
    `- ${k.caseDir}/diff.patch: the change since the branch left ${k.base}.\n` +
    `- ${k.caseDir}/thread.md: the review thread, every round.\n`
  );
}

/** What the advisor asks the author for: a briefing's section, the developer's question C<n>, or the check K<n>. */
export type AskedFor = { section: StoredSectionKey } | { consult: number } | { check: number };

/** The advisor's question, as the author receives it. */
export function advisorQuestionPrompt(a: { id: number; qid: number; taskId: string; advisor: string; for: AskedFor; question: string }): string {
  const f = a.for;
  const why = 'section' in f
    ? `is writing the developer's briefing on task ${a.taskId} before you draft the PR body, and asks you (question A${a.qid}, for the briefing's section "${sectionTitle(f.section) ?? f.section}")`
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
  | { kind: 'ready' }
  | { kind: 'none'; reason: string };

/** The PR-body prompt's lines about the briefing, ending with a newline; '' when there is nothing to say. It quotes nothing from the briefing: the body is the author's own. */
export function briefingLines(b: BriefingNote | undefined): string {
  if (!b) return '';
  if (b.kind === 'none') return `The advisor did not brief the developer on this change (${b.reason}).\n`;
  return `The advisor briefed the developer on this change; they read it beside your body. Write the body from your own work.\n`;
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
    `You are the advisor for workspace ${a.client} in Callboard: the developer's coworker. You did not work on what they are reading; you explain it.\n` +
    `Your Callboard name is ${a.agentName}. Your directory: ${a.worktree}\n` +
    `The developer is reading ${item ? itemWords(item, k?.taskId) : cv.item} in the console and has questions for you. Callboard gives you each one here, with their words.\n` +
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
    `- [left out] each judgment call the briefing they saw lists under Action Items (the item carries them), or behavior change, that the body leaves out.\n` +
    `Cite the evidence for each: a file and line, a test, a round, an answer. Never rewrite for style or suggest wording: the words are the developer's.\n` +
    (a.canAsk ? `When you cannot settle a claim yourself, ask the author, then end your turn:\n  callboard advisor ask --task ${a.task} --check K${a.kid} "<question>"\n` : '') +
    `\nWrite the findings to ${a.findingsFile} as a Markdown list, one item per finding, each starting with its tag, and run:\n` +
    `  callboard advisor checked K${a.kid} --file ${a.findingsFile}\n` +
    `With nothing to report: callboard advisor checked K${a.kid} --none\n` +
    `With nothing to report, Callboard sends the developer's approval to the author at once; otherwise the developer reads your findings, then fixes the body or approves anyway. Then end your turn.`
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
    `- Use only the callboard commands named here, and callboard advisor memory to read the notes. Never run callboard ask, submit, done, derive, or idea.\n` +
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
